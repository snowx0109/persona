package xiumiprojects

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type answer struct {
	ID    string `json:"id"`
	State state  `json:"state"`
	Code  string `json:"code"`
}

type client struct {
	t    *testing.T
	h    http.Handler
	file string
}

func newClient(t *testing.T) *client {
	t.Helper()
	home := t.TempDir()
	return &client{t: t, h: NewHandler(home), file: filepath.Join(home, "xiumi-projects", "state.json")}
}

func (c *client) send(method, path, body string) (int, answer) {
	c.t.Helper()
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, httptest.NewRequest(method, "/api/v1/xiumi/projects"+path, strings.NewReader(body)))
	var out answer
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		c.t.Fatalf("%s %s: %d %q is not JSON: %v", method, path, rec.Code, rec.Body, err)
	}
	return rec.Code, out
}

func (c *client) ok(method, path, body string) answer {
	c.t.Helper()
	code, out := c.send(method, path, body)
	if code != http.StatusOK {
		c.t.Fatalf("%s %s %s = %d %s", method, path, body, code, out.Code)
	}
	return out
}

func (c *client) refused(method, path, body string, status int, code string) {
	c.t.Helper()
	if got, out := c.send(method, path, body); got != status || out.Code != code {
		c.t.Errorf("%s %s %s = %d %q, want %d %q", method, path, body, got, out.Code, status, code)
	}
}

func (a answer) folder(t *testing.T, id string) folder {
	t.Helper()
	i := a.State.folder(id)
	if i < 0 {
		t.Fatalf("folder %s is gone", id)
	}
	return a.State.Folders[i]
}

func (a answer) project(t *testing.T, id string) project {
	t.Helper()
	i := a.State.project(id)
	if i < 0 {
		t.Fatalf("project %s is gone", id)
	}
	return a.State.Projects[i]
}

func projectOrder(st state, parent string) string {
	var in []project
	for _, p := range st.Projects {
		if p.FolderID == parent {
			in = append(in, p)
		}
	}
	slices.SortFunc(in, func(a, b project) int { return a.Order - b.Order })
	var names []string
	for i, p := range in {
		if p.Order != i {
			names = append(names, fmt.Sprintf("(gap at %d)", i))
		}
		names = append(names, p.Name)
	}
	return strings.Join(names, " ")
}

func TestEmptyStateReadsWithoutCreatingAFile(t *testing.T) {
	c := newClient(t)
	got := c.ok("GET", "/state", "").State
	if got.SchemaVersion != 1 || got.Folders == nil || got.Projects == nil || got.TaskMeta == nil || got.Workflows == nil {
		t.Fatalf("empty state = %+v", got)
	}
	if _, err := os.Stat(filepath.Dir(c.file)); !os.IsNotExist(err) {
		t.Fatalf("reading made something on disk: %v", err)
	}
}

func TestStateSurvivesARestartAndIsPrivate(t *testing.T) {
	c := newClient(t)
	id := c.ok("POST", "", `{"name":" Atlas ","icon":"🗺️","repos":[{"machine_id":"box","path":"/src/atlas/"}]}`).ID
	c.ok("PATCH", "/tasks/todo_1/meta", `{"project_id":"`+id+`","start_date":"2026-03-01","due_date":"2026-03-09"}`)
	c.ok("PUT", "/prefs", `{"layout":"gantt","scale":"week"}`)

	c.h = NewHandler(filepath.Dir(filepath.Dir(c.file)))
	got := c.ok("GET", "/state", "")
	p := got.project(t, id)
	if p.Name != "Atlas" || p.Repos[0].Path != "/src/atlas" {
		t.Errorf("project = %+v", p)
	}
	if m := got.State.TaskMeta["todo_1"]; m.ProjectID != id || m.StartDate != "2026-03-01" || m.DueDate != "2026-03-09" {
		t.Errorf("task meta = %+v", m)
	}
	if v := got.State.ViewPrefs; v.Layout != "gantt" || v.Scale != "week" {
		t.Errorf("prefs = %+v", v)
	}
	if info, err := os.Stat(c.file); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("state.json = %v, %v; want mode 0600", info.Mode(), err)
	}
}

func TestFoldersNestAndNeverLoop(t *testing.T) {
	c := newClient(t)
	a := c.ok("POST", "/folders", `{"name":"A"}`).ID
	b := c.ok("POST", "/folders", `{"name":"B","parent_id":"`+a+`"}`).ID
	d := c.ok("POST", "/folders", `{"name":"D","parent_id":"`+b+`"}`).ID

	c.refused("PATCH", "/folders/"+a, `{"parent_id":"`+a+`"}`, http.StatusConflict, "folder_cycle")
	c.refused("PATCH", "/folders/"+a, `{"parent_id":"`+d+`"}`, http.StatusConflict, "folder_cycle")
	c.refused("PATCH", "/folders/"+a, `{"parent_id":"fld_gone"}`, http.StatusBadRequest, "invalid_request")
	if got := c.ok("GET", "/state", "").folder(t, a).ParentID; got != "" {
		t.Fatalf("a refused move still moved A into %q", got)
	}
	if got := c.ok("PATCH", "/folders/"+d, `{"parent_id":""}`).folder(t, d).ParentID; got != "" {
		t.Fatalf("D is in %q, want the top level", got)
	}
}

func TestDeletingAFolderLiftsWhatItHeld(t *testing.T) {
	c := newClient(t)
	top := c.ok("POST", "/folders", `{"name":"Top"}`).ID
	mid := c.ok("POST", "/folders", `{"name":"Mid","parent_id":"`+top+`"}`).ID
	leaf := c.ok("POST", "/folders", `{"name":"Leaf","parent_id":"`+mid+`"}`).ID
	c.ok("POST", "", `{"name":"first","folder_id":"`+top+`"}`)
	c.ok("POST", "", `{"name":"second","folder_id":"`+mid+`"}`)
	moved := c.ok("POST", "", `{"name":"third","folder_id":"`+mid+`"}`).ID
	c.ok("PATCH", "/tasks/todo_1/meta", `{"project_id":"`+moved+`"}`)

	got := c.ok("DELETE", "/folders/"+mid, "")
	if got.State.folder(mid) >= 0 || got.folder(t, leaf).ParentID != top {
		t.Errorf("folders after the delete: %+v", got.State.Folders)
	}
	if order := projectOrder(got.State, top); order != "first second third" {
		t.Errorf("projects in Top = %q", order)
	}
	if got.State.TaskMeta["todo_1"].ProjectID != moved {
		t.Error("the task lost its project")
	}
	c.refused("DELETE", "/folders/"+mid, "", http.StatusNotFound, "not_found")
}

func TestReorderAndMoveProjects(t *testing.T) {
	c := newClient(t)
	f := c.ok("POST", "/folders", `{"name":"F"}`).ID
	c.ok("POST", "", `{"name":"a"}`)
	c.ok("POST", "", `{"name":"b"}`)
	id := c.ok("POST", "", `{"name":"c"}`).ID
	if got := projectOrder(c.ok("PATCH", "/"+id, `{"position":0}`).State, ""); got != "c a b" {
		t.Errorf("after moving c first: %q", got)
	}
	if got := projectOrder(c.ok("PATCH", "/"+id, `{"position":99}`).State, ""); got != "a b c" {
		t.Errorf("after moving c past the end: %q", got)
	}
	if got := projectOrder(c.ok("PATCH", "/"+id, `{"folder_id":"`+f+`"}`).State, f); got != "c" {
		t.Errorf("in F: %q", got)
	}
	c.refused("PATCH", "/"+id, `{"folder_id":"fld_gone"}`, http.StatusBadRequest, "invalid_request")
}

func TestFoldersReorder(t *testing.T) {
	c := newClient(t)
	c.ok("POST", "/folders", `{"name":"a"}`)
	b := c.ok("POST", "/folders", `{"name":"b"}`).ID
	if got := c.ok("PATCH", "/folders/"+b, `{"position":0}`); got.folder(t, b).Order != 0 {
		t.Errorf("b is at %d", got.folder(t, b).Order)
	}
}

func TestArchiveAndRestore(t *testing.T) {
	c := newClient(t)
	id := c.ok("POST", "", `{"name":"p"}`).ID
	first := c.ok("PATCH", "/"+id, `{"archived":true}`).project(t, id).ArchivedAt
	if first == "" {
		t.Fatal("not archived")
	}
	if got := c.ok("PATCH", "/"+id, `{"archived":true,"pinned":true}`).project(t, id); got.ArchivedAt != first || !got.Pinned {
		t.Errorf("archiving again = %+v", got)
	}
	if got := c.ok("PATCH", "/"+id, `{"archived":false}`).project(t, id).ArchivedAt; got != "" {
		t.Errorf("restored project still archived at %q", got)
	}
}

func TestDeletingAProjectKeepsTaskDates(t *testing.T) {
	c := newClient(t)
	id := c.ok("POST", "", `{"name":"p"}`).ID
	c.ok("PATCH", "/tasks/todo_dated/meta", `{"project_id":"`+id+`","due_date":"2026-05-01"}`)
	c.ok("PATCH", "/tasks/todo_plain/meta", `{"project_id":"`+id+`"}`)
	got := c.ok("DELETE", "/"+id, "").State
	if m, ok := got.TaskMeta["todo_dated"]; !ok || m.ProjectID != "" || m.DueDate != "2026-05-01" {
		t.Errorf("dated task = %+v", m)
	}
	if _, ok := got.TaskMeta["todo_plain"]; ok {
		t.Error("a task with nothing left to say was kept")
	}
}

func TestTaskMeta(t *testing.T) {
	c := newClient(t)
	const task = "/tasks/todo_1/meta"
	c.ok("PATCH", task, `{"project_id":"-"}`)
	c.ok("PATCH", task, `{"start_date":"2026-02-28"}`)
	c.refused("PATCH", task, `{"due_date":"2026-02-27"}`, http.StatusBadRequest, "invalid_request")
	c.refused("PATCH", task, `{"due_date":"2026-02-30"}`, http.StatusBadRequest, "invalid_request")
	c.refused("PATCH", task, `{"project_id":"prj_gone"}`, http.StatusBadRequest, "invalid_request")
	c.refused("PATCH", "/tasks/bad%20id/meta", `{}`, http.StatusBadRequest, "invalid_request")
	if m := c.ok("GET", "/state", "").State.TaskMeta["todo_1"]; m.ProjectID != "-" || m.StartDate != "2026-02-28" || m.DueDate != "" {
		t.Errorf("task meta = %+v", m)
	}
	if got := c.ok("PATCH", task, `{"project_id":"","start_date":""}`).State.TaskMeta; len(got) != 0 {
		t.Errorf("cleared meta stayed: %+v", got)
	}
}

func TestProjectInputIsChecked(t *testing.T) {
	c := newClient(t)
	id := c.ok("POST", "", `{"name":"p"}`).ID
	for name, body := range map[string]string{
		"empty name":      `{"name":"  "}`,
		"control in name": `{"name":"a\nb"}`,
		"long name":       `{"name":"` + strings.Repeat("x", maxName+1) + `"}`,
		"bad direction":   `{"direction_id":"../x"}`,
		"bad root task":   `{"root_todo_ids":["a b"]}`,
		"relative path":   `{"repos":[{"machine_id":"box","path":"src/app"}]}`,
		"parent in path":  `{"repos":[{"machine_id":"box","path":"/src/../etc"}]}`,
		"windows parent":  `{"repos":[{"machine_id":"box","path":"C:\\src\\..\\x"}]}`,
		"NUL in path":     `{"repos":[{"machine_id":"box","path":"/src\u0000"}]}`,
		"no computer":     `{"repos":[{"path":"/src"}]}`,
		"unknown field":   `{"nmae":"typo"}`,
		"not JSON":        `{`,
	} {
		t.Run(name, func(t *testing.T) {
			(&client{t: t, h: c.h}).refused("PATCH", "/"+id, body, http.StatusBadRequest, "invalid_request")
		})
	}
	got := c.ok("PATCH", "/"+id, `{"root_todo_ids":["todo_1","todo_1"],"repos":[{"machine_id":"box","path":"~/app"},{"machine_id":"pc","path":"D:\\app"},{"machine_id":"box","path":"~/app/"}]}`).project(t, id)
	if len(got.RootTodoIDs) != 1 || len(got.Repos) != 2 {
		t.Errorf("duplicates were kept: %+v", got)
	}
	c.refused("POST", "", `{}`, http.StatusBadRequest, "invalid_request")
	c.refused("PATCH", "/prj_gone", `{}`, http.StatusNotFound, "not_found")
}

func TestPrefsTakeOnlyKnownChoices(t *testing.T) {
	c := newClient(t)
	f := c.ok("POST", "/folders", `{"name":"F"}`).ID
	c.refused("PUT", "/prefs", `{"layout":"pie"}`, http.StatusBadRequest, "invalid_request")
	got := c.ok("PUT", "/prefs", `{"layout":"swimlane","lane":"machine","group":"phase","sort":"due","sort_desc":true,"collapsed":["`+f+`","fld_gone"]}`).State.ViewPrefs
	if got.Lane != "machine" || got.SortDesc == nil || !*got.SortDesc || !slices.Equal(got.Collapsed, []string{f}) {
		t.Errorf("prefs = %+v", got)
	}
}

func TestASortDirectionIsKeptAsChosen(t *testing.T) {
	c := newClient(t)
	for _, tc := range []struct{ sent, want string }{
		{`{"sort":"due"}`, `{"sort":"due"}`},
		{`{"sort":"due","sort_desc":false}`, `{"sort":"due","sort_desc":false}`},
		{`{"sort":"due","sort_desc":true}`, `{"sort":"due","sort_desc":true}`},
	} {
		answered := c.ok("PUT", "/prefs", tc.sent).State.ViewPrefs
		stored, err := loadState(c.file)
		if err != nil {
			t.Fatal(err)
		}
		read := c.ok("GET", "/state", "").State.ViewPrefs
		for where, got := range map[string]viewPrefs{"answer": answered, "file": stored.ViewPrefs, "next read": read} {
			if raw, err := json.Marshal(got); err != nil || string(raw) != tc.want {
				t.Errorf("sent %s, %s has %s (%v), want %s", tc.sent, where, raw, err, tc.want)
			}
		}
	}
}

func TestTheVersionBeforeIsBackedUp(t *testing.T) {
	c := newClient(t)
	backup := c.file + backupSuffix
	c.ok("POST", "", `{"name":"first"}`)
	if _, err := os.Stat(backup); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a backup of nothing: %v", err)
	}
	first, err := os.ReadFile(c.file)
	if err != nil {
		t.Fatal(err)
	}
	c.ok("POST", "", `{"name":"second"}`)
	if got, err := os.ReadFile(backup); err != nil || string(got) != string(first) {
		t.Errorf("backup = %q (%v), want the first version", got, err)
	}
	if info, err := os.Stat(backup); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("backup mode = %v (%v)", info, err)
	}
	// A damaged file is refused and must not push the good backup out; put back, the backup reads.
	if err := os.WriteFile(c.file, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	c.refused("POST", "", `{"name":"third"}`, http.StatusConflict, "projects_unreadable")
	if err := os.Rename(backup, c.file); err != nil {
		t.Fatal(err)
	}
	if got := c.ok("GET", "/state", "").State.Projects; len(got) != 1 || got[0].Name != "first" {
		t.Errorf("after putting the backup back: %+v", got)
	}
	// No backup is a smaller loss than the change itself.
	if err := os.MkdirAll(filepath.Join(backup, "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := c.ok("POST", "", `{"name":"fourth"}`).State.Projects; len(got) != 2 {
		t.Errorf("a blocked backup stopped the write: %+v", got)
	}
}

func TestAnUnreadableFileIsNeverOverwritten(t *testing.T) {
	for name, text := range map[string]string{
		"cut short":   `{"schema_version":1,"projects":[{"id":"prj_`,
		"empty":       ``,
		"no version":  `{"projects":[]}`,
		"newer build": `{"schema_version":2,"projects":[]}`,
	} {
		t.Run(name, func(t *testing.T) {
			c := newClient(t)
			if err := os.MkdirAll(filepath.Dir(c.file), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(c.file, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
			c.refused("GET", "/state", "", http.StatusConflict, "projects_unreadable")
			c.refused("POST", "", `{"name":"p"}`, http.StatusConflict, "projects_unreadable")
			if got, err := os.ReadFile(c.file); err != nil || string(got) != text {
				t.Errorf("the file is now %q (%v)", got, err)
			}
		})
	}
}

func TestAHandEditedLoopStillReads(t *testing.T) {
	c := newClient(t)
	if err := os.MkdirAll(filepath.Dir(c.file), 0o700); err != nil {
		t.Fatal(err)
	}
	text := `{"schema_version":1,"workflows":[{"id":"wf"}],
		"folders":[{"id":"a","name":"a","parent_id":"b"},{"id":"b","name":"b","parent_id":"a"},{"id":"c","name":"c","parent_id":"gone"}],
		"projects":[{"id":"p","name":"p","folder_id":"gone"}]}`
	if err := os.WriteFile(c.file, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	got := c.ok("PATCH", "/p", `{"pinned":true}`)
	if top := slices.ContainsFunc(got.State.Folders, func(f folder) bool { return f.ID != "c" && f.ParentID == "" }); !top {
		t.Errorf("the loop was kept: %+v", got.State.Folders)
	}
	if got.folder(t, "c").ParentID != "" || got.project(t, "p").FolderID != "" {
		t.Error("a missing parent was kept")
	}
	if len(got.State.Workflows) != 1 {
		t.Error("the reserved workflows were dropped")
	}
}

func TestAFailedWriteKeepsTheOldFile(t *testing.T) {
	c := newClient(t)
	c.ok("POST", "", `{"name":"kept"}`)
	before, err := os.ReadFile(c.file)
	if err != nil {
		t.Fatal(err)
	}
	if err := saveState(filepath.Join(filepath.Dir(c.file), "missing", stateFile), state{}); err == nil {
		t.Fatal("writing into a missing directory succeeded")
	}
	// A directory in the way makes the rename fail after the temporary file was written.
	blocked := filepath.Join(filepath.Dir(c.file), "blocked")
	if err := os.MkdirAll(filepath.Join(blocked, "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := saveState(blocked, state{}); err == nil {
		t.Fatal("replacing a directory succeeded")
	}
	if after, err := os.ReadFile(c.file); err != nil || string(after) != string(before) {
		t.Errorf("state.json changed: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(c.file), "*.tmp-*")); len(left) != 0 {
		t.Errorf("temporary files left behind: %v", left)
	}
}

func TestConcurrentWritesAreAllKept(t *testing.T) {
	c := newClient(t)
	const writers = 40
	codes := make([]int, writers)
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			rec := httptest.NewRecorder()
			body := strings.NewReader(fmt.Sprintf(`{"name":"p%d"}`, i))
			c.h.ServeHTTP(rec, httptest.NewRequest("POST", "/api/v1/xiumi/projects", body))
			codes[i] = rec.Code
			c.h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/v1/xiumi/projects/state", nil))
		})
	}
	wg.Wait()
	for i, code := range codes {
		if code != http.StatusOK {
			t.Errorf("writer %d got %d", i, code)
		}
	}
	got := c.ok("GET", "/state", "").State
	if len(got.Projects) != writers || got.Revision != writers {
		t.Fatalf("%d projects at revision %d, want %d of each", len(got.Projects), got.Revision, writers)
	}
	ids := map[string]bool{}
	for _, p := range got.Projects {
		ids[p.ID] = true
	}
	if len(ids) != writers {
		t.Errorf("only %d distinct ids", len(ids))
	}
}

func TestOfTwoListEditsMadeFromTheSameListsOneIsRefused(t *testing.T) {
	for _, list := range []struct{ field, base, a, b string }{
		{"repos", `{"machine_id":"m","path":"/base"}`, `{"machine_id":"m","path":"/a"}`, `{"machine_id":"m","path":"/b"}`},
		{"root_todo_ids", `"todo_base"`, `"todo_a"`, `"todo_b"`},
	} {
		t.Run(list.field, func(t *testing.T) {
			c := newClient(t)
			made := c.ok("POST", "", `{"name":"p","`+list.field+`":[`+list.base+`]}`)
			seen := made.project(t, made.ID).ListsRevision
			edit := func(revision string, items ...string) string {
				return `{"` + list.field + `":[` + strings.Join(items, ",") + `],"expected_lists_revision":"` + revision + `"}`
			}
			own := []string{list.a, list.b}
			replies := make([]*httptest.ResponseRecorder, len(own))
			start := make(chan struct{})
			wg := &sync.WaitGroup{}
			for i := range own {
				replies[i] = httptest.NewRecorder()
				wg.Go(func() {
					<-start
					c.h.ServeHTTP(replies[i], httptest.NewRequest("PATCH", "/api/v1/xiumi/projects/"+made.ID, strings.NewReader(edit(seen, list.base, own[i]))))
				})
			}
			close(start)
			wg.Wait()
			won := slices.IndexFunc(replies, func(r *httptest.ResponseRecorder) bool { return r.Code == http.StatusOK })
			if won < 0 {
				t.Fatalf("both were refused: %s, %s", replies[0].Body, replies[1].Body)
			}
			lost := 1 - won
			no := answer{}
			if err := json.Unmarshal(replies[lost].Body.Bytes(), &no); err != nil || replies[lost].Code != http.StatusConflict || no.Code != "project_changed" {
				t.Fatalf("the other got %d %s, want 409 project_changed", replies[lost].Code, replies[lost].Body)
			}
			items := func(a answer) int {
				p := a.project(t, made.ID)
				return len(p.Repos) + len(p.RootTodoIDs)
			}
			now := c.ok("GET", "/state", "")
			if now.State.Revision != made.State.Revision+1 || items(now) != 2 {
				t.Fatalf("after one of two edits: %+v", now.State)
			}
			// made again from what is there now, the other edit joins the first
			after := c.ok("PATCH", "/"+made.ID, edit(now.project(t, made.ID).ListsRevision, list.base, own[won], own[lost]))
			if items(after) != 3 {
				t.Errorf("after both edits: %+v", after.State)
			}
		})
	}
}

func TestOnlyItsListsMoveAProjectsListsRevision(t *testing.T) {
	c := newClient(t)
	id := c.ok("POST", "", `{"name":"p","repos":[{"machine_id":"m","path":"/a"}]}`).ID
	other := c.ok("POST", "", `{"name":"other"}`).ID
	of := func(a answer) string { return a.project(t, id).ListsRevision }
	seen := of(c.ok("GET", "/state", ""))
	if seen == "" {
		t.Fatal("a project is read without a lists_revision")
	}
	for _, edit := range [][3]string{
		{"PUT", "/prefs", `{"layout":"table"}`},
		{"PATCH", "/tasks/todo_1/meta", `{"project_id":"` + id + `"}`},
		{"PATCH", "/" + other, `{"position":0,"repos":[{"machine_id":"m","path":"/b"}]}`},
		{"PATCH", "/" + id, `{"name":"q","pinned":true}`},
	} {
		if got := of(c.ok(edit[0], edit[1], edit[2])); got != seen {
			t.Errorf("%s %s moved it", edit[0], edit[1])
		}
	}
	moved := of(c.ok("PATCH", "/"+id, `{"repos":[],"expected_lists_revision":"`+seen+`"}`))
	if moved == seen {
		t.Error("other repositories did not move it")
	}
	if raw, err := os.ReadFile(c.file); err != nil || strings.Contains(string(raw), "lists_revision") {
		t.Errorf("it is stored (%v):\n%s", err, raw)
	}
	// a client that knows nothing of it is not refused
	c.ok("PATCH", "/"+id, `{"root_todo_ids":["todo_1"]}`)
	c.refused("PATCH", "/"+id, `{"name":"r","repos":[],"expected_lists_revision":"`+moved+`"}`, http.StatusConflict, "project_changed")
	if p := c.ok("GET", "/state", "").project(t, id); p.Name != "q" || len(p.RootTodoIDs) != 1 {
		t.Errorf("a refused edit left %+v", p)
	}
}

func TestEditsAreStampedWithTheServiceClock(t *testing.T) {
	now := time.Date(2026, 3, 1, 8, 0, 0, 0, time.FixedZone("", 3600))
	s := newService(t.TempDir(), func() time.Time { return now }, func(p string) string { return p + "1" })
	c := &client{t: t, h: s.handler()}
	c.ok("POST", "", `{"name":"p"}`)
	now = now.Add(time.Hour)
	p := c.ok("PATCH", "/prj_1", `{"name":"q"}`).project(t, "prj_1")
	if p.CreatedAt != "2026-03-01T07:00:00Z" || p.UpdatedAt != "2026-03-01T08:00:00Z" {
		t.Errorf("created %s, updated %s", p.CreatedAt, p.UpdatedAt)
	}
}
