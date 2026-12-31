package taskapp

import (
	"fmt"
	"maps"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nwverse/persona/server/internal/assistant/startfailure"
	"github.com/nwverse/persona/server/internal/i18n"
	"github.com/nwverse/persona/server/internal/proto"
)

// StartClaims coordinates starts for one service. A plan taking over a task
// owns its start until linking or failure. A new Inbox task only reserves its
// ID while the source is bound, without making a routed message wait.
// The mutex is a leaf lock. All queue writes and waits happen outside it.
type StartClaims struct {
	mu                sync.Mutex
	active            map[string]*startResult
	reserved          map[string]*startResult
	plans, admissions map[string]int
	// queued are the to-dos whose approved start waits in line, and since when this service knows. The plans keep the
	// line itself; SyncQueued takes it from them.
	queued map[string]time.Time
	// changes moves, under mu and after the change, whenever Underway may answer differently.
	changes atomic.Uint64
}

func NewStartClaims() StartClaims {
	return StartClaims{
		active: make(map[string]*startResult), reserved: make(map[string]*startResult),
		plans: make(map[string]int), admissions: make(map[string]int), queued: make(map[string]time.Time),
	}
}

// StartClaim identifies a single attempt. Its result is immutable once done closes.
type StartClaim struct {
	id     string
	result *startResult
}

type startResult struct {
	plan, admission bool
	// A retry or takeover tolerates an active route. Request and quota gates
	// tolerate a concurrent dispatch even though they do not own its slot.
	retryOrReuse, gated bool
	done                chan struct{}
	agent               proto.Session
	uncertain           bool
}

// Claim elects one starter. A concurrent card message waits for the same
// attempt, including a takeover whose previous agent is already unlinked.
func (b *StartClaims) Claim(id string) (StartClaim, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if cur := b.active[id]; cur != nil {
		return StartClaim{id, cur}, false
	}
	return StartClaim{id, b.begin(id)}, true
}

func (b *StartClaims) begin(id string) *startResult {
	r := &startResult{done: make(chan struct{})}
	b.active[id] = r
	b.changes.Add(1)
	return r
}

// Finish publishes the outcome even if the attempt already yielded its marks.
// Only this attempt's waiters can observe the result.
func (b *StartClaims) Finish(c StartClaim, agent proto.Session, uncertain bool) {
	if c.result == nil {
		return // shared plans have no exclusive reservation
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.reserved[c.id] == c.result {
		delete(b.reserved, c.id)
	}
	b.drop(c)
	if c.result.done == nil {
		return
	}
	select {
	case <-c.result.done:
		return
	default:
		c.result.agent, c.result.uncertain = agent, uncertain
		close(c.result.done)
	}
}

// DropDuplicate settles a workspace refusal against the other launches. A
// simultaneous refusal must see the marks gone before it makes its decision.
func (b *StartClaims) DropDuplicate(c StartClaim, otherAgent bool) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	r := c.result
	plans, admissions := b.plans[c.id], b.admissions[c.id]
	if r.plan {
		plans--
	}
	if r.admission || r.gated {
		admissions--
	}
	active := b.active[c.id]
	otherRetry := active != nil && active != r && !r.retryOrReuse
	if !otherAgent && plans <= 0 && admissions <= 0 && !otherRetry {
		return false
	}
	b.drop(c)
	return true
}

func (b *StartClaims) drop(c StartClaim) {
	// A takeover keeps its routed messages waiting through plan settlement.
	if b.active[c.id] == c.result && b.reserved[c.id] != c.result {
		delete(b.active, c.id)
	}
	if c.result.plan {
		releaseSlot(b.plans, c.id)
		c.result.plan = false
	}
	if c.result.admission {
		releaseSlot(b.admissions, c.id)
		c.result.admission = false
	}
	b.changes.Add(1)
}

func releaseSlot(slots map[string]int, id string) {
	if slots[id] == 1 {
		delete(slots, id)
	} else {
		slots[id]--
	}
}

// Wait returns the agent that accepted the message, or an empty session when
// the caller must re-read the task's links. An uncertain start must not retry.
func (c StartClaim) Wait(wait time.Duration, relayed bool) (proto.Session, error) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-c.result.done:
		if c.result.uncertain {
			return proto.Session{}, i18n.Err("assistant-tasks.route_waited_unconfirmed")
		}
		return c.result.agent, nil
	case <-timer.C:
		if relayed {
			return proto.Session{}, AgentUnavailable("assistant-tasks.route_starting")
		}
		return proto.Session{}, i18n.Err("assistant-tasks.route_starting")
	}
}

// NotReusable explains why a requested to-do cannot be used by this plan.
func NotReusable(id, why string) error {
	return fmt.Errorf("todo_id %s cannot be used: %s (leave todo_id out and the task gets a todo of its own)", id, why)
}

// TakeoverStatus distinguishes a reservation from a start for the refusal text.
func (b *StartClaims) TakeoverStatus(id string) (reserved, inFlight bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.reserved[id] != nil, b.inFlight(id)
}

func (b *StartClaims) ClaimTakeover(id string) (StartClaim, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.reserved[id] != nil {
		return StartClaim{}, NotReusable(id, "another plan is starting an agent on it")
	}
	if b.inFlight(id) {
		return StartClaim{}, NotReusable(id, startfailure.StartingAgain)
	}
	r := b.begin(id)
	b.reserved[id] = r
	return StartClaim{id, r}, nil
}

func (b *StartClaims) ReserveInbox(id string) StartClaim {
	b.mu.Lock()
	defer b.mu.Unlock()
	r := &startResult{}
	b.reserved[id] = r
	return StartClaim{id, r}
}

// TaskStartOnWay covers retries, continuations, successors and takeovers.
func (b *StartClaims) TaskStartOnWay(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.active[id] != nil
}

// InFlight also includes asynchronous plan starts and admission queue dispatches.
func (b *StartClaims) InFlight(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.inFlight(id)
}

func (b *StartClaims) inFlight(id string) bool {
	return b.active[id] != nil || b.plans[id] > 0 || b.admissions[id] > 0
}

// AdmissionBusy excludes plan starts when recovering persisted admission claims.
func (b *StartClaims) AdmissionBusy(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.admissions[id] > 0 || b.active[id] != nil
}

// TrackPlan adds the async plan slot to this attempt's existing retry or
// admission claim. The launch policy does not grant ownership of either.
func (b *StartClaims) TrackPlan(id string, c StartClaim, retryOrReuse, gated bool) StartClaim {
	b.mu.Lock()
	defer b.mu.Unlock()
	if c.result == nil {
		c = StartClaim{id, &startResult{}}
	}
	b.plans[id]++
	c.result.plan, c.result.retryOrReuse, c.result.gated = true, retryOrReuse, gated
	b.changes.Add(1)
	return c
}

// TrackAdmission covers the queue write and the async retry it may launch.
func (b *StartClaims) TrackAdmission(id string) StartClaim {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.admissions[id]++
	b.changes.Add(1)
	return StartClaim{id, &startResult{admission: true}}
}

// NoteQueued records that to-do id's approved start waits in line, or no longer does.
func (b *StartClaims) NoteQueued(id string, waits bool) {
	if id == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, known := b.queued[id]; known == waits {
		return
	}
	if waits {
		b.queued[id] = time.Now()
	} else {
		delete(b.queued, id)
	}
	b.changes.Add(1)
}

// SyncQueued takes ids, read from the plans at or after readAt, as the whole line: it restores the line after a restart
// and drops starts that left it unseen. One noted since readAt stays, as the read may have missed it.
func (b *StartClaims) SyncQueued(ids map[string]bool, readAt time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	before := len(b.queued)
	maps.DeleteFunc(b.queued, func(id string, since time.Time) bool { return !ids[id] && since.Before(readAt) })
	changed := len(b.queued) != before
	for id := range ids {
		if _, known := b.queued[id]; !known {
			b.queued[id], changed = readAt, true
		}
	}
	if changed {
		b.changes.Add(1)
	}
}

// Changes moves whenever Underway may answer differently.
func (b *StartClaims) Changes() uint64 { return b.changes.Load() }

// Underway adds to ids the to-dos with a start in flight or in line, and returns the Changes they are of.
func (b *StartClaims) Underway(ids map[string]bool) uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	for id := range b.active {
		ids[id] = true
	}
	for id := range b.plans {
		ids[id] = true
	}
	for id := range b.admissions {
		ids[id] = true
	}
	for id := range b.queued {
		ids[id] = true
	}
	return b.changes.Load()
}
