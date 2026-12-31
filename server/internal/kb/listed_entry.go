package kb

import (
	"context"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// entryStampers is how many files EntryStamps looks at at once: a stat is short, and a large kind has thousands.
const entryStampers = 16

// FileStamp tells one version of an entity's file from another without reading it, as metaCache does.
type FileStamp struct{ stamp metaStamp }

// Missing says that there was no file.
func (s FileStamp) Missing() bool { return s.stamp.size == -1 }

// Modified is when the file was written; the zero time when that is not known.
func (s FileStamp) Modified() time.Time {
	if s.stamp.size < 0 {
		return time.Time{}
	}
	return time.Unix(0, s.stamp.mod)
}

// EntryIDs are the ids the files of kind are kept under (SafeID), without reading a file.
func (e *Engine) EntryIDs(ctx context.Context, kind string) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return e.Store.entityIDs(kind)
}

// EntryStamps are the stamps of the files ListedEntry reads for ids (EntryIDs of kind), in their order.
func (e *Engine) EntryStamps(ctx context.Context, kind string, ids []string) ([]FileStamp, error) {
	out, dir := make([]FileStamp, len(ids)), filepath.Join(e.Store.Dir, kind)
	workers := min(entryStampers, runtime.GOMAXPROCS(0), len(ids))
	wg := &sync.WaitGroup{}
	for w := range workers {
		wg.Go(func() {
			for i := w * len(ids) / workers; i < (w+1)*len(ids)/workers && ctx.Err() == nil; i++ {
				out[i] = FileStamp{entryStamp(filepath.Join(dir, ids[i], "meta.json"))}
			}
		})
	}
	wg.Wait()
	return out, ctx.Err()
}

// ListedEntry reads one project, topic, chat or person as List shows it, less what List takes from other files (a
// project's sources and freshness, a topic's derived rank). read is false when its file is gone or cannot be read, and
// listed when List leaves it out for what the file says; what the archive fence hides is the caller's to ask
// (ArchiveHidden).
func (e *Engine) ListedEntry(kind, id string) (en Entry, listed, read bool) {
	s := e.Store
	switch kind {
	case KindProject:
		if p, ok := s.Project(id); ok {
			return projectListEntry(p, nil, nil), p.Live(), true
		}
	case KindTopic:
		if strings.HasPrefix(id, ".") { // no topic (TopicsContext)
			return Entry{}, false, true
		}
		if t, ok := s.Topic(id); ok {
			return topicEntry(t), t.Points > 0, true
		}
	case KindChat:
		if c, ok := s.Chat(id); ok {
			return chatEntry(c), true, true
		}
	case KindPerson:
		if p, ok := s.Person(id); ok {
			return personEntry(p), p.Status != "ignored", true
		}
	}
	return Entry{}, false, false
}

func chatEntry(c *Chat) Entry {
	en := Entry{Kind: KindChat, ID: c.ID, Name: c.Name, OneLine: c.OneLine, Importance: c.Importance,
		Relevance: c.Relevance, Tags: c.Tags, Updated: c.LastAt, Extra: c.Kind, Source: c.Source}
	sens, cat := SensitivityOfTagging(c.Tagging)
	applyEntrySensitivity(&en, sens, cat)
	return en
}

func personEntry(p *Person) Entry {
	en := Entry{Kind: KindPerson, ID: p.ID, Name: p.Name, OneLine: p.Note, Importance: p.Importance,
		Relevance: p.Relevance, Tags: p.Tags, Updated: p.LastSeen}
	sens, cat := SensitivityOfTagging(p.Tagging)
	applyEntrySensitivity(&en, sens, cat)
	return en
}
