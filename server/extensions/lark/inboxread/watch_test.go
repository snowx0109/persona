//go:build !windows

package inboxread

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	cli "github.com/nwverse/persona/server/extensions/lark/larkcli"
)

const (
	plantedChat   = "oc_planted_chat"
	plantedBody   = "planted message body"
	plantedToken  = "u-planted-token"
	plantedStdout = "planted stdout"
)

// watchReader is a signed-in login whose searches answer fail (nil: one message, once) and are recorded.
type watchReader struct {
	Reader
	mu       sync.Mutex
	started  time.Time
	fail     func(search int) error
	searches []time.Duration // since started
	starts   []string        // the start each search asked for

	direct func() error            // what the direct chats' list answers; nil: no chat
	asked  func(chat string) error // what a search of one chat answers; nil: no message
}

type watchLog struct {
	mu    sync.Mutex
	lines []string
}

func (*watchReader) AuthStatus(context.Context) (cli.AuthStatus, error) {
	return cli.AuthStatus{LoggedIn: true, OpenID: "ou_me", AppID: "cli_app"}, nil
}

func (*watchReader) BotOpenID(context.Context) (string, error) { return "ou_bot", nil }

func (r *watchReader) ListDirectChats(context.Context, int) (cli.ChatList, error) {
	if r.direct != nil {
		return cli.ChatList{}, r.direct()
	}
	return cli.ChatList{}, nil
}

func (*watchReader) ListMessages(context.Context, string, string, string, int) (cli.MessagePage, error) {
	return cli.MessagePage{}, nil
}

func (*watchReader) OwnedDocuments(context.Context, string) ([]cli.OwnedDocument, string, error) {
	return nil, "", nil
}

func (r *watchReader) SearchMessages(ctx context.Context, _ string, opts cli.SearchOptions) (cli.MessagePage, error) {
	if err := ctx.Err(); err != nil {
		return cli.MessagePage{}, err
	}
	if opts.ChatID != "" && r.asked != nil {
		return cli.MessagePage{}, r.asked(opts.ChatID)
	}
	if opts.AtMe || opts.Sender != "" { // the seed of the topics, not a round's search
		return cli.MessagePage{}, nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.searches = append(r.searches, time.Since(r.started))
	r.starts = append(r.starts, opts.Start)
	if err := r.fail(len(r.searches)); err != nil {
		return cli.MessagePage{}, err
	}
	return cli.MessagePage{Messages: []cli.Message{{
		MessageID: "om_new", ChatID: "oc_direct", ChatType: "p2p", MsgType: "text", Content: []byte(`"hello"`),
		CreateTime: r.started.Format(time.RFC3339), Sender: cli.Sender{ID: "ou_other", Name: "Example", SenderType: "user"},
	}}}, nil
}

func (r *watchReader) at() []time.Duration {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]time.Duration(nil), r.searches...)
}

func (l *watchLog) logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *watchLog) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

// startWatch runs Watch on reader in the current bubble. stop ends it and returns what it returned and how long that took.
func startWatch(t *testing.T, reader *watchReader) (c *Collector, lines *watchLog, changes func() int, stop func() (error, time.Duration)) {
	t.Helper()
	reader.started = time.Now()
	c, lines = langCollector(reader, nil), &watchLog{}
	c.logf = lines.logf
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	var mu sync.Mutex
	changed := 0
	go func() {
		done <- c.Watch(ctx, func() {
			mu.Lock()
			defer mu.Unlock()
			changed++
		})
	}()
	return c, lines, func() int {
			mu.Lock()
			defer mu.Unlock()
			return changed
		}, func() (error, time.Duration) {
			asked := time.Now()
			cancel()
			err := <-done
			return err, time.Since(asked)
		}
}

func near(at []time.Duration, want ...time.Duration) bool {
	if len(at) != len(want) {
		return false
	}
	for i := range at {
		if d := at[i] - want[i]; d < 0 || d > time.Second {
			return false
		}
	}
	return true
}

func TestWatchRecoversFromOneFailedPoll(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reader := &watchReader{fail: func(search int) error {
			if search == 1 {
				return cli.NewError(cli.KindOther, nil, nil)
			}
			return nil
		}}
		c, _, changes, stop := startWatch(t, reader)
		time.Sleep(watchRetryFirst + time.Second) // sleep-ok: the clock is synctest's
		synctest.Wait()
		if got := reader.at(); !near(got, 0, watchRetryFirst) {
			t.Fatalf("searches at %v, want one retry after %s", got, watchRetryFirst)
		}
		if changes() != 1 || len(inboxThings(t, c)) != 1 {
			t.Fatalf("changes %d, items %d, want the message the failed poll missed", changes(), len(inboxThings(t, c)))
		}
		time.Sleep(c.Interval()) // sleep-ok: the clock is synctest's
		synctest.Wait()
		if got := reader.at(); len(got) != 3 {
			t.Fatalf("searches at %v, want the next round to follow", got)
		}
		if err, _ := stop(); err != nil {
			t.Fatalf("watch ended with %v", err)
		}
	})
}

// A failure that lasts is retried within its first round alone, then costs one poll a round, is logged once, and the
// first good round reads from where the last good one would have.
func TestWatchContinuesThroughALastingFailure(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const broken = 12
		reader := &watchReader{fail: func(search int) error {
			if search <= broken {
				return cli.NewError(cli.KindTimeout, nil, nil)
			}
			return nil
		}}
		c, lines, changes, stop := startWatch(t, reader)
		c.inboxMu.Lock()
		c.inboxState.Cursor, c.inboxState.TopicsSeeded = "2030-01-01T00:00:00Z", true
		c.inboxMu.Unlock()
		rounds := broken - watchRetries
		time.Sleep(time.Duration(rounds)*c.Interval() - time.Second) // sleep-ok: the clock is synctest's
		synctest.Wait()
		if got := reader.at(); len(got) != broken || got[3]-got[2] < c.Interval() {
			t.Fatalf("searches at %v, want %d: %d in the first round and one in each after it", got, broken, 1+watchRetries)
		}
		if got := lines.all(); len(got) != 1 || !strings.Contains(got[0], "kind=timeout") {
			t.Fatalf("logged %q, want one line for the lasting failure", got)
		}
		c.inboxMu.Lock()
		cursor := c.inboxState.Cursor
		c.inboxMu.Unlock()
		if cursor != "2030-01-01T00:00:00Z" || changes() != 0 {
			t.Fatalf("cursor %q after failures, changes %d", cursor, changes())
		}
		time.Sleep(c.Interval()) // sleep-ok: the clock is synctest's
		synctest.Wait()
		if got := lines.all(); len(got) != 2 || !strings.Contains(got[1], fmt.Sprintf("after %d failed rounds", rounds)) || changes() != 1 {
			t.Fatalf("logged %q, changes %d, want the recovery told once", got, changes())
		}
		if last := reader.starts[len(reader.starts)-1]; last != "2030-01-01T00:00:00Z" {
			t.Fatalf("the first good round read from %q", last)
		}
		if err, _ := stop(); err != nil {
			t.Fatalf("watch ended with %v", err)
		}
	})
}

func TestWatchDoesNotRetryAtOnceWhatNeedsTheUser(t *testing.T) {
	for _, kind := range []cli.ErrorKind{cli.KindExpired, cli.KindNotLoggedIn, cli.KindMissingPermission, cli.KindNotInstalled, cli.KindRateLimited} {
		t.Run(string(kind), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				reader := &watchReader{fail: func(int) error { return cli.NewError(kind, nil, nil) }}
				c, _, _, stop := startWatch(t, reader)
				time.Sleep(c.Interval() + time.Second) // sleep-ok: the clock is synctest's
				synctest.Wait()
				if got := reader.at(); !near(got, 0, c.Interval()) {
					t.Fatalf("searches at %v, want one a round", got)
				}
				if err, _ := stop(); err != nil {
					t.Fatalf("watch ended with %v", err)
				}
			})
		})
	}
}

// One failure that lasts ends the round's tries, wherever it stands among those that pass, and is the one told.
func TestWatchDoesNotRetryAtOnceAMixedFailure(t *testing.T) {
	timeout, limited := cli.NewError(cli.KindTimeout, nil, nil), cli.NewError(cli.KindRateLimited, nil, errors.New(plantedBody))
	other, denied := cli.NewError(cli.KindOther, nil, nil), cli.NewError(cli.KindMissingPermission, nil, errors.New(plantedToken))
	for name, test := range map[string]struct {
		err  error
		want string // the kind told; empty when every failure can pass
	}{
		"passes first":     {errors.Join(timeout, limited), "rate_limited"},
		"lasts first":      {errors.Join(limited, timeout), "rate_limited"},
		"nested":           {errors.Join(other, fmt.Errorf(plantedBody+": %w", errors.Join(timeout, errors.Join(nil, denied)))), "missing_permission"},
		"several verbs":    {fmt.Errorf("%w, %w: "+plantedChat, timeout, limited), "rate_limited"},
		"behind a failure": {cli.NewError(cli.KindTimeout, nil, errors.Join(other, limited)), "rate_limited"},
		"all pass":         {errors.Join(timeout, fmt.Errorf("%w, %w", other, cli.NewError(cli.KindStalePageToken, nil, nil))), ""},
		"a store's too":    {errors.Join(errors.New(plantedBody), timeout), ""},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				c, lines, _, stop := startWatch(t, &watchReader{fail: func(int) error { return test.err }})
				reader := c.runner.(*watchReader)
				time.Sleep(c.Interval() - time.Second) // sleep-ok: the clock is synctest's
				synctest.Wait()
				_, _ = stop()
				tries, kind := 1, test.want
				if test.want == "" {
					tries, kind = 1+watchRetries, "timeout"
				}
				if got := reader.at(); len(got) != tries {
					t.Errorf("searches at %v, want %d in the round", got, tries)
				}
				got := strings.Join(lines.all(), "\n")
				if len(lines.all()) != 1 || !strings.HasSuffix(got, "kind="+kind) {
					t.Errorf("logged %q, want one line about %s", got, kind)
				}
				for _, secret := range []string{plantedChat, plantedBody, plantedToken} {
					if strings.Contains(got, secret) {
						t.Errorf("logged %q, which has %q", got, secret)
					}
				}
			})
		})
	}
}

// The sources of a round fail each for itself: a limit one of them met counts whatever the others say after it.
func TestWatchDoesNotRetryAtOnceWhenOneSourceMetALimit(t *testing.T) {
	timeout, limited := cli.NewError(cli.KindTimeout, nil, nil), cli.NewError(cli.KindRateLimited, nil, nil)
	for name, test := range map[string]struct {
		fail  func(*Collector, *watchReader)
		tries int
	}{
		"followed groups": {func(_ *Collector, r *watchReader) {
			r.asked = func(chat string) error { return map[string]error{"oc_a": limited, "oc_b": timeout}[chat] }
		}, 1},
		"direct chats": {func(_ *Collector, r *watchReader) {
			r.direct = func() error { return timeout }
			r.asked = func(string) error { return limited }
		}, 1},
		"documents": {func(c *Collector, r *watchReader) {
			r.direct = func() error { return timeout }
			c.docs.setRateLimit(time.Now().Add(time.Hour))
		}, 1},
		"none": {func(_ *Collector, r *watchReader) {
			r.direct = func() error { return timeout }
			r.asked = func(string) error { return timeout }
		}, 1 + watchRetries},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				reader := &watchReader{started: time.Now(), fail: func(int) error { return nil }}
				c := langCollector(reader, nil)
				c.logf = (&watchLog{}).logf
				c.ensureDocuments()
				c.ownerPromiseGroups = map[string]struct{}{"oc_a": {}, "oc_b": {}}
				if _, err := c.Poll(t.Context()); err != nil { // a group is read from its second round on
					t.Fatal(err)
				}
				test.fail(c, reader)
				before := len(reader.at())
				if err := c.watchRound(t.Context(), func() {}, true); err == nil {
					t.Fatal("the round did not fail")
				}
				if got := len(reader.at()) - before; got != test.tries {
					t.Errorf("%d tries in the round, want %d", got, test.tries)
				}
			})
		})
	}
}

func TestWatchStopsAtOnceDuringARetryWait(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reader := &watchReader{fail: func(int) error { return cli.NewError(cli.KindOther, nil, nil) }}
		_, lines, _, stop := startWatch(t, reader)
		time.Sleep(watchRetryFirst / 2) // sleep-ok: the clock is synctest's
		synctest.Wait()
		if err, took := stop(); err != nil || took != 0 {
			t.Fatalf("stopped with %v after %s, want nil at once", err, took)
		}
		if got := reader.at(); len(got) != 1 || len(lines.all()) != 0 {
			t.Fatalf("searches at %v, logged %q", got, lines.all())
		}
	})
}

func TestWatchWithoutAReaderEnds(t *testing.T) {
	if err := New(nil, nil).Watch(t.Context(), func() {}); cli.KindOf(err) != cli.KindNotInstalled {
		t.Fatalf("watch without a reader returned %v", err)
	}
}

func TestWatchLogsTheCommandAndNothingItSaidOrWasGiven(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "lark-cli")
	script := `#!/bin/sh
case "$*" in
*"auth status"*) echo '{"appId":"cli_app","userOpenId":"ou_me","userName":"Example","tokenStatus":"valid"}' ;;
*) echo '` + plantedStdout + " " + plantedChat + `'; echo '` + plantedBody + " " + plantedToken + `' >&2; exit 7 ;;
esac
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	runner := cli.New(cli.Config{Bin: bin, Profile: "planted-profile", Timeout: 10 * time.Second})
	_, searchErr := runner.SearchMessages(t.Context(), plantedBody, cli.SearchOptions{ChatID: plantedChat, PageToken: plantedToken})
	if searchErr == nil {
		t.Fatal("the planted failure did not fail")
	}
	for name, test := range map[string]struct {
		err  error
		want string
	}{
		"command": {searchErr, `command="im +messages-search" exit=7 kind=other`},
		"store":   {errors.Join(errors.New(plantedBody), errors.New(plantedToken)), "the Inbox state could not be read or saved"},
		"cause":   {cli.NewError(cli.KindOther, nil, errors.New(plantedBody)), "kind=other"},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				_, lines, _, stop := startWatch(t, &watchReader{fail: func(int) error { return test.err }})
				time.Sleep(time.Minute) // sleep-ok: the clock is synctest's
				synctest.Wait()
				_, _ = stop()
				got := strings.Join(lines.all(), "\n")
				if !strings.Contains(got, test.want) {
					t.Fatalf("logged %q, want %q", got, test.want)
				}
				for _, secret := range []string{plantedChat, plantedBody, plantedToken, plantedStdout, "planted-profile", "--"} {
					if strings.Contains(got, secret) {
						t.Fatalf("logged %q, which has %q", got, secret)
					}
				}
			})
		})
	}
}
