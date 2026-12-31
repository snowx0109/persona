package searchindex

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistant/conversationhistory"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/conversationlog/logwire"
	"github.com/nwverse/persona/server/internal/rpc"
)

// A conversation is read on the machines its segments are recorded on, which can be away (asleep) or gone (removed, or
// registered again under another id). What a read found is noted of the machine that failed (failedOn), not of the one
// the conversation is listed on. Gone is a permanent refusal (refusal.go). Away is a wait of the machine's: each time its wait
// runs out every due conversation gets one try, because the manager can answer some of them without the machine, and
// the next wait is twice as long. Either ends when the hub lists the machine again.

// machineInventory is the hub's machine list as one sweep read it. A nil one knows nothing.
type machineInventory struct {
	up       map[string]bool // each id of the machines listed: whether a call to it would go out now
	known    map[string]bool // the ids listed, and those the hub knows but keeps out of the list
	complete bool            // the list is every machine there is: an id not known is gone
}

// machineList is the hub's answer the inventory is made of.
type machineList struct {
	Devices  []assistantwire.Device `json:"devices"`
	Complete bool                   `json:"complete"`
	Others   []string               `json:"others"`
}

// machineWait is how long the reads of a machine that is away wait.
type machineWait struct {
	until   time.Time
	last    time.Duration
	missing bool // an inventory since the first failure did not have the machine up: once one does, it came back
}

// removed says whether machine is certainly not registered. An empty list proves nothing: a hub that lists no machine at
// all, such as one that just started, says nothing about which one is gone.
func (inv *machineInventory) removed(machine string) bool {
	return inv != nil && inv.complete && len(inv.up) > 0 && machine != "" && !inv.known[machine]
}

// readInventory asks the hub for its machines; nil when it does not answer.
func (c *Component) readInventory(ctx context.Context) *machineInventory {
	callCtx, cancel := context.WithTimeout(ctx, searchCallTimeout)
	defer cancel()
	res := machineList{}
	if err := c.host.Call(WithBackgroundCall(callCtx), assistantwire.DeviceAll, assistantwire.DeviceDevicesList, map[string]any{}, &res); err != nil {
		return nil
	}
	inv := &machineInventory{up: map[string]bool{}, known: map[string]bool{}}
	for _, d := range res.Devices {
		if d.ID == "" {
			continue
		}
		ids := []string{d.ID}
		if c.search.aliases != nil {
			ids = append(ids, c.search.aliases(d.ID)...)
		}
		for _, id := range ids {
			inv.known[id] = true
			inv.up[id] = inv.up[id] || d.Online || d.Reachable
		}
	}
	inv.complete = res.Complete
	for _, id := range res.Others {
		inv.known[id] = true
	}
	return inv
}

// noteMachinesBack ends the waits of the machines that are up again and the refusals of those registered again. The
// inventory is read only when there are some.
func (c *Component) noteMachinesBack(inventory func() *machineInventory) {
	c.search.mu.Lock()
	waiting := len(c.search.away) > 0
	for _, r := range c.search.refusal {
		waiting = waiting || r.Key == assistantwire.CodeNoDevice
	}
	c.search.mu.Unlock()
	if !waiting {
		return
	}
	inv := inventory()
	if inv == nil {
		return
	}
	c.search.mu.Lock()
	defer c.search.mu.Unlock()
	for machine, w := range c.search.away {
		if !inv.up[machine] {
			w.missing = true
			c.search.away[machine] = w
			continue
		}
		// Up without having been missing is a list that has not noticed yet: ending the wait would only fail again.
		if !w.missing {
			continue
		}
		delete(c.search.away, machine)
		for k := range c.search.retry {
			if cmp.Or(c.search.awaits[k], k.machine) == machine {
				c.search.clearRetry(k)
			}
		}
	}
	for k, r := range c.search.refusal {
		if _, listed := inv.up[r.on(k)]; listed && r.Key == assistantwire.CodeNoDevice {
			c.search.clearRefusal(k)
		}
	}
}

// spans says whether a read of conversation k can ask a machine other than its own: false only when that is certain.
func (c *Component) spans(lookup conversationhistory.LogicalLookup, k searchKey) bool {
	if c.search.owners == nil {
		return false // an index without logical conversations
	}
	if lookup == nil {
		return true
	}
	row, err := lookup(k.machine, k.session)
	if err != nil {
		return true
	}
	return row != nil && slices.ContainsFunc(row.Segments, func(seg logwire.Segment) bool { return !c.isMachine(k.machine, seg.MachineID) })
}

// isMachine says whether id is machine or another id it goes by.
func (c *Component) isMachine(machine, id string) bool {
	return id == machine || c.search.aliases != nil && slices.Contains(c.search.aliases(machine), id)
}

// failedOn is the machine a read of conversation k failed on; empty when it cannot be told, which is no reason to make
// any machine's conversations wait.
func (c *Component) failedOn(err error, k searchKey, spans bool) string {
	machine := conversationhistory.FailedMachine(err)
	if machine == "" && spans {
		return ""
	}
	if machine == "" || c.isMachine(k.machine, machine) {
		return k.machine
	}
	return machine
}

// waitUntil makes conversation k wait until at, for machine when that is away and not k's own. The caller holds x.mu.
func (x *searchIndex) waitUntil(k searchKey, at time.Time, machine string) {
	x.clearRetry(k)
	x.retry[k] = at
	if machine != "" && machine != k.machine {
		x.awaits[k] = machine
	}
}

// clearRetry ends conversation k's wait. The caller holds x.mu.
func (x *searchIndex) clearRetry(k searchKey) {
	delete(x.retry, k)
	delete(x.awaits, k)
}

// machineAway notes that a read at now found machine away: when its conversations are read again and how long that is.
// first is true for the read that started this wait. The caller holds x.mu.
func (x *searchIndex) machineAway(machine string, now time.Time) (until time.Time, wait time.Duration, first bool) {
	w := x.away[machine]
	if first = !now.Before(w.until); first {
		w.last = min(max(2*w.last, searchRetryAfter), searchOfflineMax)
		w.until = now.Add(w.last)
		x.away[machine] = w
	}
	return w.until, w.last, first
}

// noteMachineRead ends, after a good read of conversation k, the wait of the machine that answered: the one k waited
// for, or k's own when it spans no other. One the inventory says is away keeps its wait: the manager answered that read
// itself. The caller holds x.mu.
func (x *searchIndex) noteMachineRead(k searchKey, spans bool) {
	machine := x.awaits[k]
	if machine == "" && !spans {
		machine = k.machine
	}
	if !x.away[machine].missing {
		delete(x.away, machine)
	}
}

// isMachineAwayError reports a read that failed because the hub has no such machine or no connection to it, as the
// manager's sentinels or as an unmapped RPC error.
func isMachineAwayError(err error) bool {
	if errors.Is(err, assistantwire.ErrNoDevice) || errors.Is(err, apierr.ErrOffline) {
		return true
	}
	re := (*rpc.Error)(nil)
	return errors.As(err, &re) && (re.Code == assistantwire.CodeNoDevice || re.Code == assistantwire.CodeMachineOffline)
}
