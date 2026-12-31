package larkcli

import (
	"errors"
	"fmt"
	"testing"
)

func TestCommandNameKeepsValuesOut(t *testing.T) {
	for _, test := range []struct {
		args []string
		want string
	}{
		{[]string{"im", "+messages-search", "--query", "planted"}, "im +messages-search"},
		{[]string{"im", "chats", "get", "--chat-id", "planted"}, "im chats get"},
		{[]string{"api", "GET", "/open-apis/im/v1/messages/planted"}, "api GET"},
		{[]string{"profile", "remove", "planted"}, "profile remove"},
		{[]string{"later", "planted"}, "later"},
		{[]string{"im", "--chat-id", "planted"}, "im"},
		{[]string{"--version"}, ""},
		{nil, ""},
	} {
		if got := commandName(test.args); got != test.want {
			t.Errorf("commandName(%q) = %q, want %q", test.args, got, test.want)
		}
	}
}

func TestFailureOfLooksAtEveryFailure(t *testing.T) {
	limited := func(kind ErrorKind) bool { return kind == KindRateLimited }
	timeout := failedCommand([]string{"im", "+chat-list"}, neverExited, NewError(KindTimeout, nil, nil))
	limit := failedCommand([]string{"im", "+messages-search"}, 4, NewError(KindRateLimited, nil, nil))
	for name, err := range map[string]error{
		"alone":      limit,
		"after":      errors.Join(timeout, limit),
		"before":     errors.Join(limit, timeout),
		"nested":     fmt.Errorf("a: %w", errors.Join(errors.New("planted"), fmt.Errorf("%w, %w", timeout, limit))),
		"as a cause": failedCommand([]string{"im", "+messages-search"}, 4, NewError(KindOther, nil, errors.Join(NewError(KindRateLimited, nil, nil)))),
	} {
		found := FailureOf(err, limited)
		command, code, _, _ := FailedCommand(found)
		if KindOf(found) != KindRateLimited || command != "im +messages-search" || code != 4 {
			t.Errorf("%s: found %v of %q, exit %d", name, found, command, code)
		}
	}
	for _, err := range []error{nil, errors.New("planted"), errors.Join(timeout, timeout)} {
		if found := FailureOf(err, limited); found != nil {
			t.Errorf("FailureOf(%v) = %v", err, found)
		}
	}
}

func TestFailedCommandKeepsTheFailure(t *testing.T) {
	failure := NewError(KindMissingPermission, []string{"im:message"}, nil)
	err := fmt.Errorf("round: %w", failedCommand([]string{"im", "+chat-list"}, 3, failure))
	command, code, exited, ok := FailedCommand(err)
	if command != "im +chat-list" || code != 3 || !exited || !ok {
		t.Fatalf("FailedCommand = %q %d %v %v", command, code, exited, ok)
	}
	if KindOf(err) != KindMissingPermission || len(MissingScopes(err)) != 1 || err.Error() != "round: "+failure.Error() {
		t.Fatalf("the failure changed: %v", err)
	}
	if _, _, exited, ok := FailedCommand(failedCommand([]string{"im"}, neverExited, failure)); exited || !ok {
		t.Fatalf("a command that never exited: exited %v, ok %v", exited, ok)
	}
	if _, _, _, ok := FailedCommand(errors.New("planted")); ok {
		t.Fatal("an error of no command names one")
	}
	if failedCommand([]string{"im"}, 0, nil) != nil {
		t.Fatal("a success became a failure")
	}
}
