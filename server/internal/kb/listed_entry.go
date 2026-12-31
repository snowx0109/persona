package kb

import (
	"context"
	"strings"
)

// EntryIDs are the ids the files of kind are kept under (SafeID), without reading a file.
func (e *Engine) EntryIDs(ctx context.Context, kind string) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return e.Store.entityIDs(kind)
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
