package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant/kernel/seam"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/kb"
)

// timesStore is a database whose entity index answers with the update times written to it.
type timesStore struct {
	*kbStore
	mu    sync.Mutex
	times map[string]map[string]time.Time
	lost  bool         // writes of the index fail
	ask   func() error // called at each question; its error is the answer
	asked int
}

// recentRig is a knowledge base with an index, and what was logged.
type recentRig struct {
	*Component
	st   *timesStore
	e    *kb.Engine
	now  time.Time
	logs *[]string
}

func newTimesStore() *timesStore {
	return &timesStore{kbStore: newKBStore(), times: map[string]map[string]time.Time{}}
}

func (s *timesStore) PutKBEntity(_ context.Context, kind, id, _, _ string, _ int, _ []string, _ string, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lost {
		return errors.New("the database is down")
	}
	if s.times[kind] == nil {
		s.times[kind] = map[string]time.Time{}
	}
	s.times[kind][id] = at.Truncate(time.Microsecond) // as Postgres keeps it
	return nil
}

func (s *timesStore) KBEntityTimes(_ context.Context, kinds []string) (map[string]map[string]time.Time, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked++
	if s.ask != nil {
		if err := s.ask(); err != nil {
			return nil, err
		}
	}
	out := map[string]map[string]time.Time{}
	for _, kind := range kinds {
		for id, at := range s.times[kind] {
			if out[kind] == nil {
				out[kind] = map[string]time.Time{}
			}
			out[kind][id] = at
		}
	}
	return out, nil
}

func newRecentRig(t *testing.T) *recentRig {
	t.Helper()
	return openRecentRig(t, newTimesStore(), t.TempDir())
}

// openRecentRig is a process that starts on dir and an index others may have written.
func openRecentRig(t *testing.T, st *timesStore, dir string) *recentRig {
	t.Helper()
	r := &recentRig{st: st, now: time.Now().UTC().Truncate(time.Second), logs: new([]string)}
	mu := &sync.Mutex{}
	r.Component = kbServiceOn(t, newFakeHub(), r.st, dir, func(f string, a ...any) {
		mu.Lock()
		defer mu.Unlock()
		*r.logs = append(*r.logs, fmt.Sprintf(f, a...))
	})
	r.e = kbEng(t, r.Component)
	return r
}

// file writes an entity's file as another process would: nothing is told, nothing indexed.
func (r *recentRig) file(t testing.TB, kind, id string, v any) {
	t.Helper()
	writeEntityFile(t, r.e, kind, id, v)
}

// written makes an entity's file one that was written at at.
func (r *recentRig) written(t testing.TB, kind, id string, at time.Time) {
	t.Helper()
	if err := os.Chtimes(r.e.Store.Path(kind, id, "meta.json"), at, at); err != nil {
		t.Fatal(err)
	}
}

// person has a file and a row, both saying at.
func (r *recentRig) person(t testing.TB, id string, at time.Time) {
	t.Helper()
	r.file(t, kb.KindPerson, id, &kb.Person{ID: id, Name: "Person " + id, LastSeen: at})
	r.row(t, kb.KindPerson, id, at)
}

func (r *recentRig) row(t testing.TB, kind, id string, at time.Time) {
	t.Helper()
	if err := r.st.PutKBEntity(t.Context(), kind, id, "", "", 0, nil, "", at); err != nil {
		t.Fatal(err)
	}
}

// recent is the answer for query, and its ids in order.
func (r *recentRig) recent(t testing.TB, query string) (body, ids string) {
	t.Helper()
	w := httptest.NewRecorder()
	serveHTTP(r.Component, w, httptest.NewRequest(http.MethodGet, "/api/v1/kb/recent?"+query, nil))
	if w.Code != http.StatusOK {
		t.Fatalf("%s: %d %s", query, w.Code, w.Body)
	}
	var out assistantwire.KBRecentResponse
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	list := []string{}
	for _, it := range out.Items {
		list = append(list, string(it.ID))
	}
	return w.Body.String(), strings.Join(list, " ")
}

func writeEntityFile(t testing.TB, e *kb.Engine, kind, id string, v any) {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	p := e.Store.Path(kind, id, "meta.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

// Of the files nobody wrote lately only those of the entities the index says are recent are read: one that says
// otherwise by itself stays unread.
func TestKBRecentReadsOnlyWhatTheIndexNames(t *testing.T) {
	r := newRecentRig(t)
	r.person(t, "new", r.now.Add(-time.Hour))
	r.person(t, "old", r.now.Add(-72*time.Hour))
	r.file(t, kb.KindPerson, "old", &kb.Person{ID: "old", Name: "Says otherwise", LastSeen: r.now})
	r.written(t, kb.KindPerson, "old", r.now.Add(-72*time.Hour))
	if _, ids := r.recent(t, "kinds=people"); ids != "new" {
		t.Fatalf("listed %q, want what the index names", ids)
	}
	if r.st.asked != 1 {
		t.Fatalf("the index was asked %d times, want once", r.st.asked)
	}
}

// Without an answer from the index the files are read, all of them.
func TestKBRecentFallsBackToTheFiles(t *testing.T) {
	for name, set := range map[string]func(*recentRig){
		"query fails": func(r *recentRig) { r.st.ask = func() error { return errors.New("relation is missing") } },
		"empty":       func(r *recentRig) { clear(r.st.times) },
		"empty kind":  func(r *recentRig) { r.st.times = map[string]map[string]time.Time{kb.KindChat: {"c": r.now}} },
	} {
		t.Run(name, func(t *testing.T) {
			r := newRecentRig(t)
			r.person(t, "a", r.now.Add(-time.Hour))
			r.person(t, "b", r.now.Add(-2*time.Hour))
			set(r)
			if _, ids := r.recent(t, "kinds=people"); ids != "a b" {
				t.Fatalf("listed %q", ids)
			}
		})
	}
	t.Run("no index", func(t *testing.T) {
		c := kbServiceOn(t, newFakeHub(), newKBStore(), t.TempDir(), nil)
		r := &recentRig{Component: c, e: kbEng(t, c)}
		r.file(t, kb.KindPerson, "a", &kb.Person{ID: "a", Name: "A", LastSeen: time.Now()})
		if _, ids := r.recent(t, "kinds=people"); ids != "a" {
			t.Fatalf("listed %q", ids)
		}
	})
}

// A row can be behind its file: the file is gone, has another time, was never indexed, or changed while the database
// was down. The answer is what the files say.
func TestKBRecentCorrectsTheIndex(t *testing.T) {
	r := newRecentRig(t)
	r.person(t, "kept", r.now.Add(-time.Hour))
	r.person(t, "deleted", r.now.Add(-time.Hour))
	if err := os.RemoveAll(filepath.Dir(r.e.Store.Path(kb.KindPerson, "deleted", "meta.json"))); err != nil {
		t.Fatal(err)
	}
	r.person(t, "older", r.now.Add(-time.Hour))
	r.file(t, kb.KindPerson, "older", &kb.Person{ID: "older", Name: "Older", LastSeen: r.now.Add(-72 * time.Hour)})
	r.file(t, kb.KindPerson, "unindexed", &kb.Person{ID: "unindexed", Name: "Unindexed", LastSeen: r.now.Add(-2 * time.Hour)})
	r.person(t, "changed", r.now.Add(-72*time.Hour))
	if _, ids := r.recent(t, "kinds=people"); ids != "kept unindexed" {
		t.Fatalf("listed %q", ids)
	}
	p, _ := r.e.Store.Person("changed")
	for i, at := range []time.Time{r.now.Add(-30 * time.Minute), r.now.Add(-90 * time.Minute)} {
		p.LastSeen = at // the row keeps saying three days
		if err := r.e.Store.PutPerson(p); err != nil {
			t.Fatal(err)
		}
		want := []string{"changed kept unindexed", "kept changed unindexed"}[i]
		for range 2 {
			if _, ids := r.recent(t, "kinds=people"); ids != want {
				t.Fatalf("change %d: listed %q, want %q", i, ids, want)
			}
		}
	}
}

// A change before anything asked for the list counts too, though its row was lost.
func TestKBRecentKnowsOfEarlierChanges(t *testing.T) {
	r := newRecentRig(t)
	r.person(t, "a", r.now.Add(-72*time.Hour))
	p, _ := r.e.Store.Person("a")
	p.LastSeen = r.now
	if err := r.e.Store.PutPerson(p); err != nil {
		t.Fatal(err)
	}
	if _, ids := r.recent(t, "kinds=people"); ids != "a" {
		t.Fatalf("listed %q", ids)
	}
}

// Entities of one time are listed by kind and id, and the limit cuts that order.
func TestKBRecentIndexOrdersTies(t *testing.T) {
	r := newRecentRig(t)
	at := r.now.Add(-time.Hour)
	for _, id := range []string{"c", "a", "b"} {
		r.person(t, id, at)
	}
	r.file(t, kb.KindChat, "z", &kb.Chat{ID: "z", Name: "Z", LastAt: at})
	r.row(t, kb.KindChat, "z", at)
	body, ids := r.recent(t, "kinds=people,chats&limit=3")
	if ids != "z a b" || !strings.Contains(body, `"count":4`) {
		t.Fatalf("listed %q: %s", ids, body)
	}
}

// Over a mixed tree the index and the files give the same answer, to the byte: what a list leaves out stays out, and so
// do the times exactly on the edge of the window.
func TestKBRecentIndexAnswersAsTheFilesDo(t *testing.T) {
	r := newRecentRig(t)
	rnd := rand.New(rand.NewPCG(1, 2))
	since := r.now.Add(-24*time.Hour + 500*time.Nanosecond)
	ages := []time.Duration{0, time.Hour, time.Hour, 20 * time.Hour, 24*time.Hour - 500, 24*time.Hour - 499, 24 * time.Hour, 90 * time.Hour}
	for i := range 400 {
		id, at := fmt.Sprintf("e%03d", i), r.now.Add(-ages[rnd.IntN(len(ages))])
		if rnd.IntN(12) == 0 {
			at = time.Time{}
		}
		tag := kb.Tagging{Relevance: rnd.IntN(3)}
		if rnd.IntN(4) == 0 {
			tag.Tags = []string{"salary"}
		}
		kind := kbIndexedKinds[i%len(kbIndexedKinds)]
		switch kind {
		case kb.KindPerson:
			r.file(t, kind, id, &kb.Person{ID: id, Name: id, LastSeen: at, Status: []string{"", "ignored"}[rnd.IntN(2)], Tagging: tag})
		case kb.KindChat:
			r.file(t, kind, id, &kb.Chat{ID: id, Name: id, LastAt: at, Tagging: tag})
		case kb.KindProject:
			r.file(t, kind, id, &kb.Project{Slug: id, Name: id, Updated: at, Status: []string{"active", "merged"}[rnd.IntN(2)], Tagging: tag})
		case kb.KindTopic:
			r.file(t, kind, id, &kb.Topic{Slug: id, Name: id, Updated: at, Points: rnd.IntN(2), Tagging: tag})
		}
		if rnd.IntN(5) != 0 {
			r.row(t, kind, id, at)
		}
	}
	for _, kind := range []string{kb.KindDoc, kb.KindMeeting} {
		if err := r.e.Store.PutItem(&kb.Item{Kind: kind, ID: "i", Title: "Item", At: r.now.Add(-time.Hour), Seen: r.now}); err != nil {
			t.Fatal(err)
		}
	}
	query := "limit=100&since=" + since.Format(time.RFC3339Nano)
	for _, q := range []string{query, query + "&kinds=people", query + "&kinds=topics,projects", "limit=5", "limit=0", "since=2020-01-01T00:00:00Z&limit=100"} {
		r.st.ask = nil
		first, _ := r.recent(t, q)
		again, _ := r.recent(t, q)
		r.st.ask = func() error { return errors.New("down") }
		if files, _ := r.recent(t, q); first != files || again != files {
			t.Fatalf("%s:\nindex %s\nagain %s\nfiles %s", q, first, again, files)
		}
	}
}

// An extension without the grant is not told of a sensitive entry, nor counted it, when the index found it.
func TestKBRecentIndexHidesSensitiveEntries(t *testing.T) {
	f, st := newFakeHub(), newTimesStore()
	f.grants = map[string]DocGrant{"plain-ext": docGrant{}}
	c := kbServiceOn(t, f, st, t.TempDir(), nil)
	r := &recentRig{Component: c, st: st, e: kbEng(t, c)}
	at := time.Now().Add(-time.Hour)
	r.person(t, "open", at)
	r.person(t, "private", at)
	r.file(t, kb.KindPerson, "private", &kb.Person{ID: "private", Name: "P", LastSeen: at, Tagging: kb.Tagging{SensitiveCategories: []string{"health"}}})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/kb/recent?kinds=people", nil)
	req.Header.Set(assistantwire.RoleHeader, roleExtension)
	req.Header.Set(assistantwire.ExtensionHeader, "plain-ext")
	w := httptest.NewRecorder()
	serveHTTP(c, w, req)
	if body := w.Body.String(); w.Code != http.StatusOK || !strings.Contains(body, `"count":1`) || strings.Contains(body, "private") {
		t.Fatalf("%d %s", w.Code, body)
	}
	if _, ids := r.recent(t, "kinds=people"); ids != "open private" {
		t.Fatalf("the owner sees %q", ids)
	}
}

// What a pending deletion hides is hidden from the index's answer too, also once its time is known.
func TestKBRecentIndexRespectsTheArchiveFence(t *testing.T) {
	r := newRecentRig(t)
	for _, source := range []string{"left", "deleting"} {
		r.file(t, kb.KindChat, source, &kb.Chat{ID: source, Connector: source, Source: source, Name: source, LastAt: r.now})
		r.row(t, kb.KindChat, source, r.now)
	}
	rows := r.kbIndexedTimes(t.Context(), kbIndexedKinds)[kb.KindChat]
	for _, want := range []int{2, 1} {
		got, err := r.kbUpdatedEntries(t.Context(), r.e, kb.KindChat, r.now.Add(-time.Hour), rows)
		if err != nil || len(got) != want || want == 1 && got[0].ID != "left" {
			t.Fatalf("listed %+v (%v), want %d", got, err, want)
		}
		r.e.ArchiveFence = func() []kb.ArchiveExclusion { return []kb.ArchiveExclusion{kb.ExcludeArchive("deleting", nil)} }
	}
}

// A request that is gone while the index is asked gets no answer, reads no file and is no failure of the index.
func TestKBRecentStopsWithItsRequest(t *testing.T) {
	r := newRecentRig(t)
	r.person(t, "a", r.now)
	ctx, cancel := context.WithCancel(t.Context())
	r.st.ask = func() error { cancel(); return ctx.Err() }
	w := httptest.NewRecorder()
	*r.logs = nil
	serveHTTP(r.Component, w, httptest.NewRequest(http.MethodGet, "/api/v1/kb/recent?kinds=people", nil).WithContext(ctx))
	if w.Body.Len() != 0 {
		t.Fatalf("answered %s", w.Body)
	}
	if got := strings.Join(*r.logs, "\n"); strings.Contains(got, "kb recent") {
		t.Fatalf("logged %s", got)
	}
}

// What was read of a file holds while the file and its row are the same, unless the file was written just before.
func TestKBFileTimesHoldForOneVersionOfTheFile(t *testing.T) {
	r := newRecentRig(t)
	ids := []string{"a"}
	version := func(age time.Duration, row time.Time) kbFileTime {
		r.file(t, kb.KindPerson, "a", &kb.Person{ID: "a", LastSeen: r.now})
		r.written(t, kb.KindPerson, "a", r.now.Add(-age))
		stamps, err := r.e.EntryStamps(t.Context(), kb.KindPerson, ids)
		if err != nil {
			t.Fatal(err)
		}
		return kbFileTime{stamp: stamps[0], row: row, indexed: !row.IsZero()}
	}
	f, first := &kbFileTimes{}, version(time.Hour, time.Time{})
	reads := func(now kbFileTime) bool {
		read, _ := f.toRead(kb.KindPerson, ids, []kbFileTime{now}, r.now.Add(-24*time.Hour))
		return len(read) == 1
	}
	if !reads(first) {
		t.Fatal("a file without a row is not read")
	}
	f.kept(kb.KindPerson, "a", first, time.Now())
	if reads(first) {
		t.Fatal("an old file that did not change is read again")
	}
	if !reads(version(time.Hour, r.now.Add(-48*time.Hour))) || !reads(version(2*time.Hour, time.Time{})) {
		t.Fatal("a file is not read again with another row or another stamp")
	}
	f.files = nil
	fresh := version(0, time.Time{})
	f.kept(kb.KindPerson, "a", fresh, r.now)
	if !reads(fresh) {
		t.Fatal("a file that was being written when it was read is not read again")
	}
}

// Another process that writes files and indexes them, or fails to, is seen at the next question, whatever this one
// read of them before.
func TestKBRecentSeesAnotherProcessesWrites(t *testing.T) {
	for name, index := range map[string]func(*recentRig, time.Time){
		"and its rows": func(r *recentRig, at time.Time) { r.row(t, kb.KindPerson, "a", at) },
		"alone":        func(*recentRig, time.Time) {},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRecentRig(t)
			r.person(t, "other", r.now.Add(-72*time.Hour))
			r.file(t, kb.KindPerson, "a", &kb.Person{ID: "a", Name: "A", LastSeen: r.now.Add(-72 * time.Hour)})
			r.written(t, kb.KindPerson, "a", r.now.Add(-2*time.Hour))
			for i, want := range []string{"", "a", ""} {
				if i > 0 {
					at := r.now.Add(-time.Duration(73-72*(i%2)) * time.Hour)
					r.file(t, kb.KindPerson, "a", &kb.Person{ID: "a", Name: "A", LastSeen: at})
					r.written(t, kb.KindPerson, "a", r.now.Add(-time.Duration(60-i)*time.Minute))
					index(r, at)
				}
				for range 2 {
					if _, ids := r.recent(t, "kinds=people"); ids != want {
						t.Fatalf("write %d: listed %q, want %q", i, ids, want)
					}
				}
			}
		})
	}
}

// A process that starts over an index its predecessor could not write goes by the files: rows can be old, missing or
// about a write that never reached the file.
func TestKBRecentAfterARestartDoesNotTrustTheIndexAlone(t *testing.T) {
	r := newRecentRig(t)
	old := r.now.Add(-72 * time.Hour)
	for _, id := range []string{"behind", "ahead", "same", "lost"} {
		r.person(t, id, old)
		r.written(t, kb.KindPerson, id, old)
	}
	r.row(t, kb.KindPerson, "ahead", r.now)
	delete(r.st.times[kb.KindPerson], "lost")
	r.st.lost = true // the database is down
	for _, id := range []string{"behind", "lost"} {
		p, _ := r.e.Store.Person(id)
		p.LastSeen = r.now.Add(-time.Hour)
		if err := r.e.Store.PutPerson(p); err != nil {
			t.Fatal(err)
		}
	}
	r.End()
	again := openRecentRig(t, r.st, r.e.Store.Dir)
	for range 2 {
		if _, ids := again.recent(t, "kinds=people"); ids != "behind lost" {
			t.Fatalf("listed %q, want what the files say", ids)
		}
	}
}

// BenchmarkKBRecentPeople is the overview's request over 8,000 people in 25,000 files, of whom 40 are recent: from the
// files, through the index, and through the index when every file was rewritten just now, which is as slow as the files
// once; for a process that has read nothing yet and for one that has. The index is in memory: a real one adds its query.
func BenchmarkKBRecentPeople(b *testing.B) {
	const people, recent = 8000, 40
	dir, st := b.TempDir(), newTimesStore()
	open := func(b *testing.B) *Component {
		f := newFakeHub()
		f.SetStore(st)
		f.hello.KB = &assistantwire.KBSettings{}
		f.logf = func(string, ...any) {}
		c := New(f, Options{Dir: dir})
		c.kbPressure.sample = func() kbResourceSample { return kbResourceSample{} }
		reg := seam.NewRegistry(f, f, f, f)
		reg.Register(NewModule(c))
		reg.Seal()
		if _, err := c.Get(context.Background()); err != nil {
			b.Fatal(err)
		}
		return c
	}
	c := open(b)
	e, err := c.Get(context.Background())
	if err != nil {
		b.Fatal(err)
	}
	now := time.Now().UTC()
	for i := range people {
		id, at := fmt.Sprintf("person-%04d", i), now.Add(-72*time.Hour)
		if i%(people/recent) == 0 {
			at = now.Add(-time.Duration(i) * time.Second)
		}
		writeEntityFile(b, e, kb.KindPerson, id, &kb.Person{ID: id, Source: "chat", SourceID: id, Name: "Person " + id, Note: strings.Repeat("note ", 40), LastSeen: at})
		if err := os.Chtimes(e.Store.Path(kb.KindPerson, id, "meta.json"), at, at); err != nil {
			b.Fatal(err)
		}
		extra := []string{"summary.md", "log.md"}
		if i < 25000-3*people {
			extra = append(extra, "notes.md")
		}
		for _, name := range extra {
			if err := os.WriteFile(e.Store.Path(kb.KindPerson, id, name), []byte("text"), 0o600); err != nil {
				b.Fatal(err)
			}
		}
		if err := st.PutKBEntity(context.Background(), kb.KindPerson, id, "", "", 0, nil, "", at); err != nil {
			b.Fatal(err)
		}
	}
	c.End()
	request := func(b *testing.B, c *Component) {
		w := httptest.NewRecorder()
		serveHTTP(c, w, httptest.NewRequest(http.MethodGet, "/api/v1/kb/recent?limit=3&kinds=people", nil))
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), fmt.Sprintf(`"count":%d`, recent)) {
			b.Fatalf("%d %s", w.Code, w.Body)
		}
	}
	for _, from := range []string{"files", "index", "rewritten"} {
		st.ask = nil
		switch from {
		case "files":
			st.ask = func() error { return errors.New("down") }
		case "rewritten":
			for i := range people {
				if err := os.Chtimes(e.Store.Path(kb.KindPerson, fmt.Sprintf("person-%04d", i), "meta.json"), now, now); err != nil {
					b.Fatal(err)
				}
			}
		}
		b.Run(from+"/first", func(b *testing.B) {
			for range b.N {
				b.StopTimer()
				c := open(b)
				b.StartTimer()
				request(b, c)
				b.StopTimer()
				c.End()
				b.StartTimer()
			}
		})
		b.Run(from+"/again", func(b *testing.B) {
			c := open(b)
			defer c.End()
			request(b, c)
			b.ResetTimer()
			for range b.N {
				request(b, c)
			}
		})
	}
}
