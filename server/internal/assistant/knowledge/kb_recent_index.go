package knowledge

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/nwverse/persona/server/internal/kb"
)

const (
	// kbIndexedTimesWait is how long the recent list waits for the index before it reads the files instead.
	kbIndexedTimesWait = 2 * time.Second
	// kbIndexedMax is how many recent entities of a kind are read one by one; for more, when they are also over a
	// quarter of the kind, the kind's list is as cheap and keeps what it read.
	kbIndexedMax = 512
)

// kbIndexedKinds are the kinds whose recent entries are found through the entity index: one file each, whose own time
// is the index's updated_at. The others need more than their file to be listed (a title, a meeting's fold).
var kbIndexedKinds = []string{kb.KindProject, kb.KindTopic, kb.KindChat, kb.KindPerson}

// kbIndexTimes is the part of the entity index the recent list reads (internal/db implements it).
type kbIndexTimes interface {
	KBEntityTimes(ctx context.Context, kinds []string) (map[string]map[string]time.Time, error)
}

type kbFileRef struct{ kind, id string }

// kbFileTime is what is known of one file. A read counts only while no change was told since it began (gen).
type kbFileTime struct {
	gen  uint64
	at   time.Time // the entity's own update time; zero when it has none or is not listed
	read bool
}

// kbFileTimes corrects the entity index, which is written after the files, not by every writer, and not when the
// database is down: an entity whose file changed in this process, or that has no row, has its file read once and the
// time kept until the file changes again. An edit made outside this process is seen when the entity is next indexed.
type kbFileTimes struct {
	mu    sync.Mutex
	files map[kbFileRef]kbFileTime
}

func (f *kbFileTimes) changed(kind, id string) {
	if !slices.Contains(kbIndexedKinds, kind) {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.files == nil {
		f.files = map[kbFileRef]kbFileTime{}
	}
	ref := kbFileRef{kind, kb.SafeID(id)}
	f.files[ref] = kbFileTime{gen: f.files[ref].gen + 1}
}

// kept records what a read that began at gen found.
func (f *kbFileTimes) kept(ref kbFileRef, gen uint64, at time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.files[ref].gen != gen {
		return
	}
	if f.files == nil {
		f.files = map[kbFileRef]kbFileTime{}
	}
	f.files[ref] = kbFileTime{gen: gen, at: at, read: true}
}

// toRead is which of ids have to be read to find those updated since, each with its gen, and how many of them are
// known to be that recent. rows are the index's times.
func (f *kbFileTimes) toRead(kind string, ids []string, rows map[string]time.Time, since time.Time) (read map[string]uint64, recent int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	read = map[string]uint64{}
	for _, id := range ids {
		file, noted := f.files[kbFileRef{kind, id}]
		at, known := file.at, file.read
		if !noted {
			at, known = rows[id]
		}
		if known && at.Before(since) {
			continue
		}
		read[id] = file.gen
		if known {
			recent++
		}
	}
	return read, recent
}

// kbIndexedTimes are the index's update times of those of kinds it covers, by kind and file id; nil without an index
// or an answer from it.
func (c *Component) kbIndexedTimes(ctx context.Context, kinds []string) map[string]map[string]time.Time {
	idx, ok := c.host.Store().(kbIndexTimes)
	kinds = slices.DeleteFunc(slices.Clone(kinds), func(kind string) bool { return !slices.Contains(kbIndexedKinds, kind) })
	if !ok || len(kinds) == 0 {
		return nil
	}
	wait, cancel := context.WithTimeout(ctx, kbIndexedTimesWait)
	defer cancel()
	rows, err := idx.KBEntityTimes(wait, kinds)
	if err != nil {
		if ctx.Err() == nil {
			c.host.Logf("kb recent: the index did not answer, reading the files: %v", err)
		}
		return nil
	}
	out := map[string]map[string]time.Time{}
	for kind, times := range rows {
		out[kind] = make(map[string]time.Time, len(times))
		for id, at := range times {
			if id = kb.SafeID(id); !at.Before(out[kind][id]) {
				out[kind][id] = at
			}
		}
	}
	return out
}

// kbUpdatedEntries are the entries of kind updated at or after since; it may hold older ones too. rows are the kind's
// times in the index: with none the whole kind is listed from its files.
func (c *Component) kbUpdatedEntries(ctx context.Context, e *kb.Engine, kind string, since time.Time, rows map[string]time.Time) ([]kb.Entry, error) {
	if len(rows) == 0 {
		return e.ListContext(ctx, kind, "")
	}
	ids, err := e.EntryIDs(ctx, kind)
	if err != nil {
		return nil, err
	}
	// The database keeps microseconds: a time just after since can be just before it there.
	read, recent := c.kb.fileTimes.toRead(kind, ids, rows, since.Add(-time.Microsecond))
	if recent > max(kbIndexedMax, len(ids)/4) {
		return e.ListContext(ctx, kind, "")
	}
	var out []kb.Entry
	for id, gen := range read {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		en, listed, ok := e.ListedEntry(kind, id)
		if !ok {
			continue
		}
		if !listed {
			en.Updated = time.Time{}
		}
		c.kb.fileTimes.kept(kbFileRef{kind, id}, gen, en.Updated)
		if listed && !e.ArchiveHidden(kind, en.ID) {
			out = append(out, en)
		}
	}
	return out, nil
}
