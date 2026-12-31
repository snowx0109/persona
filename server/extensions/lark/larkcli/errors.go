package larkcli

import (
	"errors"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"sync"
)

const (
	exitedCleanly = 0
	neverExited   = -1
)

// commandDepth is how many leading words of a command's arguments name it. Anything after them can be a chat, a profile
// or a search, so a command that is not here is named by its first word alone.
var commandDepth = map[string]int{"api": 2, "auth": 2, "config": 2, "profile": 2, "drive": 3, "im": 3, "wiki": 3}

var commandWord = sync.OnceValue(func() *regexp.Regexp { return regexp.MustCompile(`^\+?[A-Za-z][A-Za-z0-9._-]*$`) })

// Failure is an error of lark-cli's that tells its category: this package's Error, and the one a host makes instead
// (Runner.Adapt).
type Failure interface {
	error
	LarkCLIFailure() (kind string, missingScopes []string)
}

// commandFailure adds to a failure the command it is of. Its text and category stay the failure's own.
type commandFailure struct {
	error
	command string
	exit    int
}

// Error is a failure without the CLI's output, which can hold message bodies, account data or tokens.
type Error struct {
	kind   ErrorKind
	scopes []string
	cause  error
}

// KindOf returns the category of err, or KindOther for an unknown error.
func KindOf(err error) ErrorKind {
	kind, _ := failureOf(err)
	return kind
}

// MissingScopes are the scopes err says the login lacks.
func MissingScopes(err error) []string {
	_, scopes := failureOf(err)
	return scopes
}

func failureOf(err error) (ErrorKind, []string) {
	var f Failure
	if !errors.As(err, &f) {
		return KindOther, nil
	}
	kind, scopes := f.LarkCLIFailure()
	return ErrorKind(kind), scopes
}

// FailureOf returns the first failure in err whose category is one match takes, with the command it is of; nil when
// there is none. It looks at everything err wraps or joins, where KindOf tells the first category alone.
func FailureOf(err error, match func(ErrorKind) bool) error {
	if failure, ok := err.(Failure); ok {
		if kind, _ := failure.LarkCLIFailure(); match(ErrorKind(kind)) {
			return err
		}
	}
	switch wrapped := err.(type) {
	case *commandFailure:
		if found := FailureOf(wrapped.error, match); found != nil {
			return &commandFailure{error: found, command: wrapped.command, exit: wrapped.exit}
		}
	case interface{ Unwrap() []error }:
		for _, one := range wrapped.Unwrap() {
			if found := FailureOf(one, match); found != nil {
				return found
			}
		}
	case interface{ Unwrap() error }:
		return FailureOf(wrapped.Unwrap(), match)
	}
	return nil
}

func NewError(kind ErrorKind, scopes []string, cause error) *Error {
	return &Error{kind: kind, scopes: scopes, cause: cause}
}

func (e *Error) LarkCLIFailure() (string, []string) { return string(e.kind), e.scopes }
func (e *Error) Unwrap() error                      { return e.cause }

func (e *Error) Error() string {
	text := "lark-cli: " + strings.ReplaceAll(string(e.kind), "_", " ")
	if len(e.scopes) > 0 {
		scopes := append([]string(nil), e.scopes...)
		sort.Strings(scopes)
		text += ": " + strings.Join(scopes, ", ")
	}
	return text
}

func (e *commandFailure) Unwrap() error { return e.error }

func failedCommand(args []string, exit int, err error) error {
	if err == nil {
		return nil
	}
	return &commandFailure{error: err, command: commandName(args), exit: exit}
}

// FailedCommand names the command err is of, without its flags and values, and tells its exit code. exited is false for
// one that did not end by itself (it timed out, was killed or never started); ok is false when err is of no command.
func FailedCommand(err error) (command string, code int, exited, ok bool) {
	failure := (*commandFailure)(nil)
	if !errors.As(err, &failure) {
		return "", 0, false, false
	}
	if failure.exit == neverExited {
		return failure.command, 0, false, true
	}
	return failure.command, failure.exit, true, true
}

func commandName(args []string) string {
	if len(args) == 0 {
		return ""
	}
	depth := max(commandDepth[args[0]], 1)
	if len(args) > 1 && strings.HasPrefix(args[1], "+") {
		depth = 2 // a shortcut: its service and its own name
	}
	words := []string(nil)
	for _, arg := range args[:min(depth, len(args))] {
		if !commandWord().MatchString(arg) {
			break
		}
		words = append(words, arg)
	}
	return strings.Join(words, " ")
}

func exitCode(err error) int {
	exit := (*exec.ExitError)(nil)
	if errors.As(err, &exit) {
		return exit.ExitCode() // -1 for one a signal ended
	}
	return neverExited
}
