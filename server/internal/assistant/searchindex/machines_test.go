package searchindex

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/proto"
)

// machineRig is an index over a hub whose machines the test adds, removes and disconnects. Its clock is the test's.
type machineRig struct {
	*Component
	host     *testHost
	now      time.Time
	devices  []assistantwire.Device
	complete bool
	listErr  error
	readErr  error // what a read of a machine that is not online answers
	online   map[string]bool
	reads    map[string]int // by "machine/session"
}

func newMachineRig(t *testing.T, conversations ...string) *machineRig {
	t.Helper()
	r := &machineRig{now: time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC), complete: true,
		readErr: fmt.Errorf("%w %q", assistantwire.ErrNoDevice, "box"), online: map[string]bool{}, reads: map[string]int{}}
	var list []proto.Session
	for _, c := range conversations {
		machine, id, _ := strings.Cut(c, "/")
		list = append(list, proto.Session{MachineID: machine, SessionID: id, Assistant: true, Rev: 1})
	}
	r.host = newTestHost(t, list...)
	r.host.HandleCalls(func(_ context.Context, target, method string, _ any) (any, error) {
		if target != assistantwire.DeviceAll || method != assistantwire.DeviceDevicesList {
			return nil, fmt.Errorf("unexpected call %s %s", target, method)
		}
		return map[string]any{"devices": r.devices, "complete": r.complete, "others": []string{}}, r.listErr
	})
	r.Component = New(r.host)
	fastPacing(r.Component)
	r.search.now = func() time.Time { return r.now }
	r.UseIndexFakes(func(_ context.Context, machine, session string, _ int) (searchPage, error) {
		r.reads[machine+"/"+session]++
		if !r.online[machine] {
			return searchPage{}, r.readErr
		}
		return searchPage{Items: []proto.Item{tmsg(1, "user", "hello")}}, nil
	}, newMemIndexStore())
	return r
}

// machine registers id with the hub, connected or not.
func (r *machineRig) machine(id string, online bool) {
	r.online[id] = online
	for i := range r.devices {
		if r.devices[i].ID == id {
			r.devices[i].Online = online
			return
		}
	}
	r.devices = append(r.devices, assistantwire.Device{ID: id, Online: online})
}

// sweeps runs the index for d, a sweep every idle interval as the loop does.
func (r *machineRig) sweeps(t *testing.T, d time.Duration) {
	t.Helper()
	for end := r.now.Add(d); r.now.Before(end); r.now = r.now.Add(searchIdle) {
		r.searchSweep(t.Context())
	}
}

func (r *machineRig) logged(part string) (n int) {
	for _, l := range r.host.Logs() {
		if strings.Contains(l, part) {
			n++
		}
	}
	return n
}

func (r *machineRig) indexed(machine, session string) bool {
	cur, ok := r.IndexCursorOf(machine, session)
	return ok && cur.afterSeq == 1
}

// A computer that was registered again under another name leaves its old conversations on an id nobody has: each is read
// once, told once by its id, and left alone, even when it changes.
func TestRenamedMachineIsRefusedForGood(t *testing.T) {
	for name, readErr := range map[string]error{
		"no such device": fmt.Errorf("%w %q", assistantwire.ErrNoDevice, "old-name"),
		"offline":        apierr.ErrOffline,
	} {
		t.Run(name, func(t *testing.T) {
			r := newMachineRig(t, "old-name/trip", "old-name/notes", "new-name/fresh")
			r.readErr = readErr
			r.machine("new-name", true)
			r.sweeps(t, 3*time.Hour)
			r.host.list[0].Rev++
			r.sweeps(t, 3*time.Hour)
			for _, id := range []string{"trip", "notes"} {
				if got := r.reads["old-name/"+id]; got != 1 {
					t.Errorf("%s was read %d times, want once", id, got)
				}
				if got := r.logged("conversation " + id + " "); got != 1 {
					t.Errorf("%s was logged %d times, want once: %q", id, got, r.host.Logs())
				}
			}
			if len(r.host.Logs()) != 2 {
				t.Errorf("logs %q, want one line for each conversation", r.host.Logs())
			}
			if !r.indexed("new-name", "fresh") {
				t.Error("the conversation on the machine that is there was not read")
			}
		})
	}
}

// The next sweep after the id is registered again reads its conversations, without any event to say so.
func TestMachineRegisteredAgainIsRead(t *testing.T) {
	r := newMachineRig(t, "box/trip")
	r.machine("other", true)
	r.sweeps(t, time.Hour)
	if r.reads["box/trip"] != 1 {
		t.Fatalf("%d reads of a machine that is gone, want 1", r.reads["box/trip"])
	}
	r.machine("box", true)
	r.searchSweep(t.Context())
	if !r.indexed("box", "trip") {
		t.Fatal("the machine is registered again and its conversation was not read")
	}
}

// A conversation that moves off a machine that is gone is read where it is now.
func TestConversationMovedOffAGoneMachineIsRead(t *testing.T) {
	r := newMachineRig(t, "box/trip")
	r.machine("other", true)
	r.sweeps(t, time.Hour)
	moved := r.host.list[0]
	moved.MachineID = "other"
	r.host.setList(moved)
	r.searchSweep(t.Context())
	if !r.indexed("other", "trip") {
		t.Fatal("the moved conversation was not read on its new machine")
	}
}

// A list that is empty, partial or did not come says nothing about which machine is gone, and a machine known by an
// alias is not gone at all: each conversation waits and is read once the machine is there.
func TestUnknownMachineListRefusesNothing(t *testing.T) {
	for name, set := range map[string]func(*machineRig){
		"empty":   func(*machineRig) {},
		"partial": func(r *machineRig) { r.machine("other", true); r.complete = false },
		"failed":  func(r *machineRig) { r.machine("other", true); r.listErr = errors.New("hub is starting") },
		"alias": func(r *machineRig) {
			r.machine("other", false)
			r.search.aliases = func(string) []string { return []string{"box"} }
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newMachineRig(t, "box/trip")
			set(r)
			r.sweeps(t, 5*time.Minute)
			if len(r.search.refusal) != 0 {
				t.Fatalf("refused: %+v", r.search.refusal)
			}
			if r.reads["box/trip"] < 2 {
				t.Fatalf("%d reads, want it tried again", r.reads["box/trip"])
			}
			r.listErr, r.complete, r.search.aliases = nil, true, nil
			r.machine("box", true)
			r.sweeps(t, 10*time.Minute)
			if !r.indexed("box", "trip") {
				t.Fatal("the conversation was not read once its machine was there")
			}
		})
	}
}

// A computer that sleeps for a day is tried less and less often, down to twice an hour, with one line for each try
// however many conversations it holds.
func TestOfflineMachineWaitsLongerUpToACap(t *testing.T) {
	r := newMachineRig(t, "laptop/a", "laptop/b", "laptop/c")
	r.readErr = apierr.ErrOffline
	r.machine("laptop", false)
	var tries []time.Time
	for end := r.now.Add(24 * time.Hour); r.now.Before(end); r.now = r.now.Add(searchIdle) {
		before := r.reads["laptop/a"]
		r.searchSweep(t.Context())
		if r.reads["laptop/a"] > before {
			tries = append(tries, r.now)
		}
	}
	var gaps []time.Duration
	for i := 1; i < len(tries); i++ {
		gaps = append(gaps, tries[i].Sub(tries[i-1]))
	}
	want := []time.Duration{time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 16 * time.Minute}
	if len(gaps) <= len(want) {
		t.Fatalf("gaps %v", gaps)
	}
	for i, gap := range gaps {
		w := searchOfflineMax
		if i < len(want) {
			w = want[i]
		}
		if gap != w {
			t.Fatalf("gap %d is %s, want %s (all: %v)", i, gap, w, gaps)
		}
	}
	if got := len(r.host.Logs()); got != len(tries) {
		t.Fatalf("%d log lines for %d tries", got, len(tries))
	}
	if len(r.search.refusal) != 0 {
		t.Fatal("a machine that is only offline was refused for good")
	}
}

// The sweep after a computer is back reads its conversations at once, and its next absence starts from a short wait.
func TestOfflineWaitEndsWhenTheMachineIsBack(t *testing.T) {
	r := newMachineRig(t, "laptop/a", "laptop/b")
	r.readErr = apierr.ErrOffline
	r.machine("laptop", false)
	r.sweeps(t, 5*time.Hour)
	r.machine("laptop", true)
	r.searchSweep(t.Context())
	if !r.indexed("laptop", "a") || !r.indexed("laptop", "b") {
		t.Fatal("the machine is back and its conversations still wait")
	}
	r.machine("laptop", false)
	r.host.list[0].Rev++
	r.searchSweep(t.Context())
	if got := r.search.away["laptop"].last; got != searchRetryAfter {
		t.Fatalf("the next absence starts with a wait of %s, want %s", got, searchRetryAfter)
	}
}

// A machine the hub calls connected whose reads still find it away keeps its growing wait.
func TestMachineListedUpButAwayIsNotReadHot(t *testing.T) {
	r := newMachineRig(t, "box/a")
	r.readErr = apierr.ErrOffline
	r.machine("box", true)
	r.online["box"] = false
	r.sweeps(t, 2*time.Hour)
	if got := r.reads["box/a"]; got > 9 {
		t.Fatalf("%d reads in two hours", got)
	}
}
