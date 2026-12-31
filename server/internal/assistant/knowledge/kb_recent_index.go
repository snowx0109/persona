package knowledge

import (
	"context"
	"maps"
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
	// kbStampSettles is how long after a write another one can leave the file's stamp as it is: a clock behind file
	// times is that coarse, and an entity's own time, taken just before its file is written, can be that much later.
	kbStampSettles = time.Second
)

// kbIndexedKinds are the kinds whose recent entries are found through the entity index: one file each, whose own time
// is the index's updated_at. The others need more than their file to be listed (a title, a meeting's fold).
var kbIndexedKinds = []string{kb.KindProject, kb.KindTopic, kb.KindChat, kb.KindPerson}

// kbIndexTimes is the part of the entity index the recent list reads (internal/db implements it).
type kbIndexTimes interface {
	KBEntityTimes(ctx context.Context, kinds []string) (map[string]map[string]time.Time, error)
}

// kbFileTime is what a read of one file found, and what the file and its row in the index were then. It holds for as
// long as neither changes.
type kbFileTime struct {
	stamp   kb.FileStamp
	row     time.Time
	indexed bool
	at      time.Time // the entity's own update time; zero when it has none or is not listed
}

// kbFileTimes keeps the update times read from files, by kind and id, for the entities the index is no answer for. The
// index is written after the files, not by every writer, and not when the database is down; a file can also be changed
// by hand or another process, or while this one is not running. So a row alone counts only for a file nobody wrote
// within the time asked about; any other is read, and read again once its stamp or its row is another.
type kbFileTimes struct {
	mu    sync.Mutex
	files map[string]map[string]kbFileTime
}

// current says whether f still holds: the file and its row are now as they were when it was read.
func (f kbFileTime) current(now kbFileTime) bool {
	return f.stamp == now.stamp && f.indexed == now.indexed && f.row.Equal(now.row)
}

// toRead is which of ids, in order, have to be read to find those updated since, by index, and how many of them are known to be
// that recent. now is what each file and its row are.
func (f *kbFileTimes) toRead(kind string, ids []string, now []kbFileTime, since time.Time) (read []int, recent int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	files := f.files[kind]
	if len(files) > len(ids) {
		maps.DeleteFunc(files, func(id string, _ kbFileTime) bool {
			_, found := slices.BinarySearch(ids, id)
			return !found
		})
	}
	for i, id := range ids {
		if now[i].stamp.Missing() {
			continue
		}
		at, known := now[i].row, now[i].indexed
		if file, ok := files[id]; ok {
			at, known = file.at, file.current(now[i])
		} else if known && at.Before(since) {
			known = now[i].stamp.Modified().Before(since.Add(-kbStampSettles))
		}
		if known && at.Before(since) {
			continue
		}
		read = append(read, i)
		if known {
			recent++
		}
	}
	return read, recent
}

// kept records what a read of id's file found, which began at began, when the file and its row were as file has them.
// A file written that shortly before is not kept: another write may have left the same stamp.
func (f *kbFileTimes) kept(kind, id string, file kbFileTime, began time.Time) {
	if !file.stamp.Modified().Before(began.Add(-kbStampSettles)) {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.files == nil {
		f.files = map[string]map[string]kbFileTime{}
	}
	if f.files[kind] == nil {
		f.files[kind] = map[string]kbFileTime{}
	}
	f.files[kind][id] = file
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
	return rows
}

// kbRowTimes are rows by the ids the files are kept under. Most rows already are.
func kbRowTimes(ids []string, rows map[string]time.Time) map[string]time.Time {
	named := 0
	for _, id := range ids {
		if _, ok := rows[id]; ok {
			named++
		}
	}
	if named == len(rows) {
		return rows
	}
	out := make(map[string]time.Time, len(rows))
	for id, at := range rows {
		if id = kb.SafeID(id); !at.Before(out[id]) {
			out[id] = at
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
	began := time.Now()
	stamps, err := e.EntryStamps(ctx, kind, ids)
	if err != nil {
		return nil, err
	}
	rows = kbRowTimes(ids, rows)
	now := make([]kbFileTime, len(ids))
	for i, id := range ids {
		row, indexed := rows[id]
		now[i] = kbFileTime{stamp: stamps[i], row: row, indexed: indexed}
	}
	// The database keeps microseconds: a time just after since can be just before it there.
	read, recent := c.kb.fileTimes.toRead(kind, ids, now, since.Add(-time.Microsecond))
	if recent > max(kbIndexedMax, len(ids)/4) {
		return e.ListContext(ctx, kind, "")
	}
	out := []kb.Entry(nil)
	for _, i := range read {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		en, listed, ok := e.ListedEntry(kind, ids[i])
		if !ok {
			continue
		}
		file := now[i]
		if listed {
			file.at = en.Updated
		}
		c.kb.fileTimes.kept(kind, ids[i], file, began)
		if listed && !e.ArchiveHidden(kind, en.ID) {
			out = append(out, en)
		}
	}
	return out, nil
}
