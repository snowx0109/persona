package searchindex

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistant/conversationhistory"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/conversationlog/logwire"
	"github.com/nwverse/persona/server/internal/db"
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
	reads    map[string]int      // by "machine/session"
	segments map[string][]string // the machines a conversation's segments are on, by "machine/session"
	epoch    int64
	unnamed  bool // a segment's failed read does not say which machine it is about
}

func newMachineRig(t *testing.T, conversations ...string) *machineRig {
	t.Helper()
	r := &machineRig{now: time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC), complete: true,
		readErr: fmt.Errorf("%w %q", assistantwire.ErrNoDevice, "box"), online: map[string]bool{}, reads: map[string]int{}}
	list := []proto.Session(nil)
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
		for _, m := range r.segments[machine+"/"+session] {
			if r.online[m] {
				continue
			}
			if r.unnamed {
				return searchPage{}, r.readErr
			}
			return searchPage{}, conversationhistory.OnMachine(m, r.readErr)
		}
		if !r.online[machine] {
			return searchPage{}, r.readErr
		}
		return searchPage{Items: []proto.Item{tmsg(1, "user", "hello")}}, nil
	}, newMemIndexStore())
	return r
}

// span puts the segments of conversation c, listed on its own machine, on machines.
func (r *machineRig) span(c string, machines ...string) {
	r.segments = map[string][]string{c: machines}
	machine, id, _ := strings.Cut(c, "/")
	r.search.owners = func() conversationhistory.LogicalLookup {
		return func(m, session string) (*db.LogicalConversation, error) {
			if m != machine || session != id {
				return nil, nil
			}
			row := &db.LogicalConversation{MachineID: machine, SessionID: id, Epoch: r.epoch}
			for i, on := range r.segments[c] {
				row.Segments = append(row.Segments, logwire.Segment{Ordinal: i + 1, MachineID: on})
			}
			return row, nil
		}
	}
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
	tries := []time.Time(nil)
	for end := r.now.Add(24 * time.Hour); r.now.Before(end); r.now = r.now.Add(searchIdle) {
		before := r.reads["laptop/a"]
		r.searchSweep(t.Context())
		if r.reads["laptop/a"] > before {
			tries = append(tries, r.now)
		}
	}
	gaps := []time.Duration(nil)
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

// A conversation listed on one computer whose later segment is on another that sleeps makes nothing else wait: the
// computer it is listed on keeps no wait of the other's, and the conversation is read as soon as the other is back.
func TestSegmentOnAnOfflineMachineWaitsForThatMachine(t *testing.T) {
	r := newMachineRig(t, "desk/trip", "desk/notes")
	r.readErr = apierr.ErrOffline
	r.machine("desk", true)
	r.machine("laptop", false)
	r.span("desk/trip", "desk", "laptop")
	r.sweeps(t, 5*time.Hour)
	if got := r.reads["desk/trip"]; got < 2 || got > 20 {
		t.Fatalf("%d reads in five hours, want ever fewer", got)
	}
	r.host.list[1].Rev++
	before := r.reads["desk/notes"]
	r.searchSweep(t.Context())
	if r.reads["desk/notes"] != before+1 {
		t.Fatal("a changed conversation of the machine that is there was not read")
	}
	r.machine("laptop", true)
	r.searchSweep(t.Context())
	if !r.indexed("desk", "trip") {
		t.Fatal("the laptop is back and the conversation still waits")
	}
	if len(r.search.away)+len(r.search.awaits) != 0 {
		t.Fatalf("still waiting: %v %v", r.search.away, r.search.awaits)
	}
	r.machine("laptop", false)
	r.host.list[0].Rev++
	r.sweeps(t, 5*time.Hour)
	r.machine("desk", false)
	r.host.list[1].Rev++
	r.searchSweep(t.Context())
	if got := r.search.away["desk"].last; got != searchRetryAfter {
		t.Fatalf("the desk's own first absence starts with a wait of %s, want %s", got, searchRetryAfter)
	}
}

// A segment on a computer nobody has any more refuses its own conversation alone, until that computer is registered
// again or the conversation is switched.
func TestSegmentOnAGoneMachineRefusesOnlyItsConversation(t *testing.T) {
	for name, back := range map[string]func(*machineRig){
		"registered again": func(r *machineRig) { r.machine("old-name", true) },
		"switched":         func(r *machineRig) { r.segments["desk/trip"], r.epoch = []string{"desk"}, 2 },
	} {
		t.Run(name, func(t *testing.T) {
			r := newMachineRig(t, "desk/trip", "desk/notes")
			r.machine("desk", true)
			r.span("desk/trip", "desk", "old-name")
			r.sweeps(t, 3*time.Hour)
			r.host.list[0].Rev++
			r.host.list[1].Rev++
			r.sweeps(t, 3*time.Hour)
			if got := r.reads["desk/trip"]; got != 1 {
				t.Errorf("the conversation was read %d times, want once", got)
			}
			if got := r.reads["desk/notes"]; got != 2 {
				t.Errorf("the desk's other conversation was read %d times, want once for each change", got)
			}
			if r.logged("machine old-name,") != 1 || len(r.host.Logs()) != 1 {
				t.Errorf("logs %q, want one line about the machine that is gone", r.host.Logs())
			}
			back(r)
			r.searchSweep(t.Context())
			if !r.indexed("desk", "trip") {
				t.Fatal("the conversation can be read again and was not")
			}
		})
	}
}

// The computer a spanning conversation is listed on keeps its own waits and refusals, whichever of its names failed.
func TestSpanningConversationWaitsForItsOwnMachine(t *testing.T) {
	r := newMachineRig(t, "desk/trip")
	r.readErr = apierr.ErrOffline
	r.machine("desk", false)
	r.machine("laptop", true)
	r.search.aliases = func(id string) []string {
		if id == "desk" {
			return []string{"desk", "desk-before"}
		}
		return []string{id}
	}
	r.span("desk/trip", "desk-before", "laptop")
	r.sweeps(t, 5*time.Hour)
	if got := r.search.away["desk"].last; got != searchOfflineMax || len(r.search.away) != 1 {
		t.Fatalf("waits %v, want the desk's alone at its cap", r.search.away)
	}
	r.machine("desk", true)
	r.online["desk-before"] = true
	r.searchSweep(t.Context())
	if !r.indexed("desk", "trip") {
		t.Fatal("the desk is back and the conversation still waits")
	}
}

// A failure that names no machine, of a conversation that has several, is tried again every minute: it makes no
// machine wait and refuses nothing for good, whatever it says.
func TestFailureOnAnUnknownMachineIsTriedAgainSoon(t *testing.T) {
	for name, readErr := range map[string]error{
		"offline":         apierr.ErrOffline,
		"no such device":  assistantwire.ErrNoDevice,
		"another manager": otherManagersMachine{},
	} {
		t.Run(name, func(t *testing.T) {
			r := newMachineRig(t, "desk/trip")
			r.readErr, r.unnamed = readErr, true
			r.machine("other", true) // the desk itself is not in the list
			r.span("desk/trip", "desk", "laptop")
			r.sweeps(t, 10*time.Minute)
			if got := r.reads["desk/trip"]; got != 10 {
				t.Errorf("%d reads in ten minutes, want one a minute", got)
			}
			if len(r.search.away)+len(r.search.refusal) != 0 {
				t.Errorf("a machine was blamed: %v %v", r.search.away, r.search.refusal)
			}
		})
	}
}

// Another manager's computer that holds a segment is the one asked about, not the one the conversation is listed on.
func TestOwnershipRefusalOfASegmentAsksAboutItsMachine(t *testing.T) {
	r := newMachineRig(t, "desk/trip")
	r.readErr = otherManagersMachine{}
	r.machine("desk", true)
	r.machine("laptop", false)
	r.span("desk/trip", "desk", "laptop")
	r.sweeps(t, time.Hour)
	asked := []string(nil)
	r.RetryOwnershipRefusals(func(machine string) bool {
		asked = append(asked, machine)
		return machine == "desk"
	})
	r.sweeps(t, time.Hour)
	if !slices.Equal(asked, []string{"laptop"}) || r.reads["desk/trip"] != 1 {
		t.Fatalf("asked about %v and read %d times, want the laptop and once", asked, r.reads["desk/trip"])
	}
}
