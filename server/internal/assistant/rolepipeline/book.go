package rolepipeline

import (
	"sync"
	"sync/atomic"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
)

// parallelStart identifies one parallel verification round's dispatch slot, so concurrent dispatches for different
// documents or rounds do not suppress each other.
type parallelStart struct {
	TodoID     string
	CreatedAt  time.Time
	Stage      int
	Round      int
	Generation int
}

// Book is the manager's in-memory collaboration pipeline cache and parallel-dispatch start fence.
type Book struct {
	mu       sync.Mutex
	byTodo   map[string]*assistantwire.RolePipeline
	starting map[parallelStart]bool
	// startChanges moves, under mu and after the change, with starting.
	startChanges atomic.Uint64
	// polling holds the pipeline/run keys whose periodic reconciliation is in flight, across ticks.
	polling map[string]struct{}
}

// Cached returns an independent copy of the cached pipeline document, or nil.
func (b *Book) Cached(todoID string) *assistantwire.RolePipeline {
	b.mu.Lock()
	defer b.mu.Unlock()
	if p := b.byTodo[todoID]; p != nil {
		return Clone(p)
	}
	return nil
}

// SetCached replaces the cached document with an independent copy when it is newer than the cached one, preserving
// monotonic revisions so a lagging reader cannot roll the cache back.
func (b *Book) SetCached(todoID string, p *assistantwire.RolePipeline) {
	b.mu.Lock()
	if b.byTodo == nil {
		b.byTodo = map[string]*assistantwire.RolePipeline{}
	}
	cur := b.byTodo[todoID]
	if cur == nil || p.CreatedAt.After(cur.CreatedAt) || p.CreatedAt.Equal(cur.CreatedAt) && p.Revision > cur.Revision {
		b.byTodo[todoID] = Clone(p)
	}
	b.mu.Unlock()
}

// PutCachedIfAbsent stores an independent copy only when no document is cached for todoID.
func (b *Book) PutCachedIfAbsent(todoID string, p *assistantwire.RolePipeline) {
	b.mu.Lock()
	if b.byTodo == nil {
		b.byTodo = map[string]*assistantwire.RolePipeline{}
	}
	if b.byTodo[todoID] == nil {
		b.byTodo[todoID] = Clone(p)
	}
	b.mu.Unlock()
}

// DropCached forgets the cached document.
func (b *Book) DropCached(todoID string) {
	b.mu.Lock()
	delete(b.byTodo, todoID)
	b.mu.Unlock()
}

// SaveCached applies the storeless compare-and-set branch and caches the saved copy.
func (b *Book) SaveCached(p *assistantwire.RolePipeline, expected int64) (*assistantwire.RolePipeline, error) {
	b.mu.Lock()
	if b.byTodo == nil {
		b.byTodo = map[string]*assistantwire.RolePipeline{}
	}
	cur := b.byTodo[string(p.TodoID)]
	saved, err := CleanupCached(cur, p, expected)
	if err == nil {
		b.byTodo[string(p.TodoID)] = Clone(p)
	}
	b.mu.Unlock()
	return saved, err
}

// tryStart claims one parallel-dispatch start slot for key.
func (b *Book) tryStart(key parallelStart) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.starting == nil {
		b.starting = map[parallelStart]bool{}
	}
	if b.starting[key] {
		return false
	}
	b.starting[key] = true
	b.startChanges.Add(1)
	return true
}

// endStart releases the parallel-dispatch slot for key.
func (b *Book) endStart(key parallelStart) {
	b.mu.Lock()
	delete(b.starting, key)
	b.startChanges.Add(1)
	b.mu.Unlock()
}

// CachedMany returns independent copies of the cached documents for ids and the ids that are not cached.
func (b *Book) CachedMany(ids []string) (map[string]*assistantwire.RolePipeline, []string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	loaded := make(map[string]*assistantwire.RolePipeline, len(ids))
	var missing []string
	for _, id := range ids {
		if _, seen := loaded[id]; seen {
			continue
		}
		if p := b.byTodo[id]; p != nil {
			loaded[id] = Clone(p)
		} else {
			missing = append(missing, id)
		}
	}
	return loaded, missing
}

// StartingFor reports whether a parallel-dispatch start for todoID is currently in flight.
func (b *Book) StartingFor(todoID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	for key, on := range b.starting {
		if on && key.TodoID == todoID {
			return true
		}
	}
	return false
}

// StartChanges moves whenever Underway may answer differently.
func (b *Book) StartChanges() uint64 { return b.startChanges.Load() }

// Underway adds to ids the to-dos with a parallel-dispatch start in flight, and returns the StartChanges they are of.
func (b *Book) Underway(ids map[string]bool) uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	for key := range b.starting {
		ids[key.TodoID] = true
	}
	return b.startChanges.Load()
}

// Outstanding snapshots unresolved deliveries and active missing-receipt watchers while the cache lock is held.
func (b *Book) Outstanding() map[string]*assistantwire.RolePipeline {
	b.mu.Lock()
	defer b.mu.Unlock()
	return Outstanding(b.byTodo)
}

// PersonalTurnIDs lists cached pipelines with a live personal Agent turn.
func (b *Book) PersonalTurnIDs() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	var ids []string
	for id, p := range b.byTodo {
		if p.PersonalTurn != nil && p.PersonalTurn.ID != "" {
			ids = append(ids, id)
		}
	}
	return ids
}
