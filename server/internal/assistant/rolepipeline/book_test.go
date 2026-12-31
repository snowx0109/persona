package rolepipeline

import (
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
)

// The book lists a to-do for as long as a personal Agent has its stage, and its change count moves with every answer.
func TestUnderwayFollowsPersonalTurns(t *testing.T) {
	b := &Book{}
	created := time.Now().UTC()
	revision := int64(0)
	doc := func(turn *assistantwire.RolePersonalTurn, edits ...func(*assistantwire.RolePipeline)) *assistantwire.RolePipeline {
		revision++
		p := &assistantwire.RolePipeline{TodoID: "a", Revision: revision, CreatedAt: created, State: assistantwire.RolePipelineRunning,
			Stages: []assistantwire.RolePipelineStage{{PersonalAgent: &assistantwire.RolePersonalAgent{AccountID: "b"}}}, PersonalTurn: turn}
		for _, edit := range edits {
			edit(p)
		}
		return p
	}
	listed := func() bool {
		ids := map[string]bool{}
		if at := b.Underway(ids); at != b.StartChanges() {
			t.Fatalf("listed at %d, changes at %d", at, b.StartChanges())
		}
		return ids["a"]
	}
	// step runs change and wants the to-do listed or not, with the count moved only when that differs from before.
	step := func(name string, want bool, change func()) {
		t.Helper()
		was, before := listed(), b.StartChanges()
		change()
		if listed() != want || (b.StartChanges() != before) != (was != want) {
			t.Fatalf("%s: listed %v, was %v, changes %d -> %d", name, listed(), was, before, b.StartChanges())
		}
	}
	set := func(p *assistantwire.RolePipeline) func() { return func() { b.SetCached("a", p) } }
	turn := func(id string) *assistantwire.RolePersonalTurn {
		return &assistantwire.RolePersonalTurn{ID: assistantwire.RoleTurnID(id), StartedAt: created}
	}

	step("no turn", false, set(doc(nil)))
	step("the owner has to send it", false, set(doc(turn(""))))
	step("claimed", true, set(doc(&assistantwire.RolePersonalTurn{ID: "t1", SendPending: true})))
	step("sent", true, set(doc(&assistantwire.RolePersonalTurn{ID: "t1", SessionKey: "k"})))
	step("waiting", true, set(doc(&assistantwire.RolePersonalTurn{ID: "t1", SessionKey: "k", Waiting: true})))
	stale := doc(nil)
	stale.Revision = 1
	step("a late read of an older document", true, set(stale))
	step("document dropped after a failed write", true, func() { b.DropCached("a") })
	step("read again, ended meanwhile", false, set(doc(nil)))
	step("next turn", true, set(doc(turn("t2"))))
	step("nobody reads the turns", false, func() { b.FollowTurns(false) })
	step("still nobody", false, func() { b.FollowTurns(false) })
	step("read again", true, func() { b.FollowTurns(true) })
	step("blocked", false, set(doc(turn("t2"), func(p *assistantwire.RolePipeline) { p.State = assistantwire.RolePipelineNeedsUser })))
	step("rework", true, set(doc(turn("t3"), func(p *assistantwire.RolePipeline) { p.State = assistantwire.RolePipelineStateRework })))
	step("archived", false, set(doc(turn("t3"), func(p *assistantwire.RolePipeline) { p.ArchivedAt = created })))
	step("the to-do is gone", false, func() { b.Forget("a") })
	step("restored after a restart", true, func() { b.PutCachedIfAbsent("a", doc(turn("t4"))) })
	step("an Agent of this server has the stage", false, set(doc(turn("t4"), func(p *assistantwire.RolePipeline) { p.Stages[0].PersonalAgent = nil })))
	step("saved without a store", true, func() {
		if _, err := b.SaveCached(doc(turn("t5")), revision-1); err != nil {
			t.Fatal(err)
		}
	})
	step("deleted while at work", false, func() { b.Forget("a") })
}
