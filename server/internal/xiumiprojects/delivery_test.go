package xiumiprojects

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/proto"
)

const (
	fullSHA  = "0123456789abcdef0123456789abcdef01234567"
	otherSHA = "89abcdef0123456789abcdef0123456789abcdef"
	forkSHA  = "fedcba9876543210fedcba9876543210fedcba98"
	mainSHA  = "00112233445566778899aabbccddeeff00112233"
)

// fakeHub answers the inner routes from maps, keyed by path, and notes what it was asked.
type fakeHub struct {
	t       *testing.T
	mu      sync.Mutex
	asked   []string
	answers map[string]func(r *http.Request) (int, string)
	seen    []*http.Request
}

type callerKey struct{}

func newFakeHub(t *testing.T) *fakeHub {
	return &fakeHub{t: t, answers: map[string]func(*http.Request) (int, string){}}
}

func (f *fakeHub) on(path, body string) { f.refuse(path, http.StatusOK, body) }

func (f *fakeHub) refuse(path string, status int, body string) {
	f.answers[path] = func(*http.Request) (int, string) { return status, body }
}

func (f *fakeHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.asked = append(f.asked, r.URL.Path)
	f.seen = append(f.seen, r)
	answer := f.answers[r.URL.Path]
	f.mu.Unlock()
	if answer == nil {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"error":"not found","code":"not_found"}`)
		return
	}
	status, body := answer(r)
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func (f *fakeHub) times(path string) int {
	n := 0
	for _, p := range f.asked {
		if p == path {
			n++
		}
	}
	return n
}

func (f *fakeHub) send(target string) *httptest.ResponseRecorder {
	f.t.Helper()
	mux := http.NewServeMux()
	service := &deliveryService{routes: f, now: func() time.Time { return time.Date(2030, 1, 2, 12, 0, 0, 0, time.UTC) }}
	mux.Handle("GET /api/v1/xiumi/tasks/{id}/delivery", service)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/xiumi/tasks/"+target, nil)
	req.Header.Set("X-Persona-Manager", "home")
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req.WithContext(context.WithValue(req.Context(), callerKey{}, "owner")))
	return rec
}

func (f *fakeHub) ok(target string) delivery {
	f.t.Helper()
	rec := f.send(target)
	if rec.Code != http.StatusOK {
		f.t.Fatalf("%s = %d %s", target, rec.Code, rec.Body)
	}
	var out delivery
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		f.t.Fatalf("%s: %v in %s", target, err, rec.Body)
	}
	return out
}

func (f *fakeHub) task(agents, more string) {
	f.on("/api/v1/tasks/t1", fmt.Sprintf(`{"task":{"id":"t1","manager":"home","title":"Ship it","secret":"x",
		"notes":"Do the thing.\n\n**Note 2030-01-01T05:00:00Z**\nLooks close.","close_guard":{"kind":"criteria"},
		"agents":[%s]%s},"criteria":[{"criterion":"Tests pass","state":"met"},{"criterion":"Docs","state":"unchecked"}],
		"decisions":[{"id":"d1","question":"Which way?","choice":"Left","source":"card","created_at":"2030-01-01T03:00:00Z"}],
		"links":[],"handoffs":[]}`, agents, more))
	f.on("/api/v1/tasks/t1/timeline", `{"events":[{"kind":"created","at":"2030-01-01T00:00:00Z"}]}`)
}

func agentJSON(session, linked, more string) string {
	return fmt.Sprintf(`{"machine_id":"mac","session_id":%q,"linked_at":%q,"cwd":"/work/%s","agent":"claude"%s}`, session, linked, session, more)
}

// sessions answers the list for one session at a time, as the hub does for a session_id filter.
func (f *fakeHub) sessions(rows map[string]string) {
	f.answers["/api/v1/sessions"] = func(r *http.Request) (int, string) {
		q := r.URL.Query()
		if q.Get("machine_id") != "mac" || q.Get("include_archived") != "1" {
			return http.StatusBadRequest, `{}`
		}
		return http.StatusOK, `{"sessions":[` + rows[q.Get("session_id")] + `]}`
	}
}

func row(more string) string {
	return `{"title":"Run","model":"m-1","state":"idle","started_at":"2030-01-01T01:00:00Z","updated_at":"2030-01-01T02:00:00Z"` + more + `}`
}

func (f *fakeHub) items(session, body string) { f.on("/api/v1/sessions/mac/"+session+"/items", body) }

func (f *fakeHub) prices(body string) { f.on("/api/v1/launchers/catalog", body) }

const flatPrice = `{"models":[{"id":"m-1","price":{"input":1,"output":10,"cache_read":0.1,"cache_write":2}}]}`

func TestDeliveryOverviewAndReviewsAreLight(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), `,"supervision":{"state":"working","round":2,
		"criteria":[{"criterion":"Tests pass","state":"met","at":"2030-01-01T04:00:00Z","artifacts":[{"kind":"pr"}]}],
		"reviews":[
			{"at":"2030-01-01T02:00:00Z","verdict":"rework","round":1,"note":"Add a test","checks":[{"criterion":"Docs","met":false}]},
			{"at":"2030-01-01T04:00:00Z","verdict":"needs_user","headline":"Pick","owner_response":"Go on","owner_response_at":"2030-01-01T04:30:00Z"}],
		"auto_review":{"state":"done","outcome":"findings","started_at":"2030-01-01T02:10:00Z","ended_at":"2030-01-01T02:20:00Z","findings":"A leak","count":2,"blocking":1,"machine_id":"mac","session_id":"rv"},
		"investigation_findings":{"items":[{"id":"f1","summary":"Slow","next":"Cache it","reported_at":"2030-01-01T02:30:00Z"}]}}`)
	out := hub.ok("t1/delivery")

	if want := []string{"/api/v1/tasks/t1", "/api/v1/tasks/t1/timeline"}; !slices.Equal(hub.asked, want) {
		t.Errorf("asked %v, want only %v", hub.asked, want)
	}
	for _, r := range hub.seen {
		if r.Context().Value(callerKey{}) != "owner" || r.Header.Get("X-Persona-Manager") != "home" || r.Header.Get("Accept-Encoding") != "" {
			t.Errorf("%s was not asked as the caller: %v", r.URL, r.Header)
		}
	}
	if out.Runs != nil || out.Usage != nil || out.Diff != nil {
		t.Error("a part nobody asked for was sent")
	}
	if out.Overview.Description != "Do the thing." || string(out.Overview.Task["title"]) != `"Ship it"` || out.Overview.Task["close_guard"] == nil {
		t.Errorf("overview = %q %v", out.Overview.Description, out.Overview.Task)
	}
	if _, ok := out.Overview.Task["secret"]; ok {
		t.Error("a field the page does not show was passed on")
	}
	if c := out.Overview.Criteria; len(c) != 2 || c[0]["artifacts"] == nil || c[1]["artifacts"] != nil || string(c[1]["state"]) != `"unchecked"` {
		t.Errorf("criteria = %v", c)
	}
	if s := out.Overview.Session; s == nil || s.SessionID != "s1" {
		t.Errorf("session = %+v", s)
	}
	var kinds []string
	for _, e := range out.Reviews.Events {
		kinds = append(kinds, e.Kind)
	}
	want := []string{"lifecycle", "review", "auto_review", "finding", "decision", "review", "answer", "note"}
	if !slices.Equal(kinds, want) || out.Reviews.Round != 2 || out.Reviews.Partial {
		t.Errorf("events = %v (round %d), want %v", kinds, out.Reviews.Round, want)
	}
	if e := out.Reviews.Events[2]; e.Blocking != 1 || e.SessionID != "rv" || e.Text != "A leak" {
		t.Errorf("auto review = %+v", e)
	}
	if e := out.Reviews.Events[7]; e.Text != "Looks close." || e.At != "2030-01-01T05:00:00Z" {
		t.Errorf("note = %+v", e)
	}
}

func TestDeliveryKeepsTheTaskWhenItsTimelineFails(t *testing.T) {
	hub := newFakeHub(t)
	hub.task("", "")
	hub.refuse("/api/v1/tasks/t1/timeline", http.StatusServiceUnavailable, `{"code":"assistant_offline"}`)
	if out := hub.ok("t1/delivery"); !out.Reviews.Partial || len(out.Reviews.Events) == 0 {
		t.Errorf("reviews = %+v", out.Reviews)
	}
}

func TestDeliveryRefusals(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), "")
	hub.sessions(map[string]string{"s1": row("")})
	hub.refuse("/api/v1/tasks/gone", http.StatusNotFound, `{"error":"no such task","code":"task_not_found"}`)
	hub.refuse("/api/v1/tasks/hidden", http.StatusForbidden, `{"error":"no","code":"scope_required"}`)
	hub.refuse("/api/v1/tasks/away", http.StatusServiceUnavailable, `{"error":"away","code":"assistant_offline"}`)
	hub.answers["/api/v1/tasks/broken"] = func(*http.Request) (int, string) { panic("boom") }
	open := "t1/delivery?include=diff&path=a.go&machine_id=mac"
	for target, want := range map[string]struct {
		status int
		code   string
	}{
		"gone/delivery":                                {404, "task_not_found"},
		"hidden/delivery":                              {403, "scope_required"},
		"away/delivery":                                {503, "assistant_offline"},
		"broken/delivery":                              {502, ""},
		"-bad/delivery":                                {400, "invalid_request"},
		"a%2Fb/delivery":                               {400, "invalid_request"},
		"t1/delivery?include=runs,money":               {400, "invalid_request"},
		"t1/delivery?path=a.go":                        {400, "invalid_request"},
		open + "&session_id=s1":                        {400, "invalid_request"},
		open + "&session_id=s1&source=commit&commit=x": {400, "invalid_request"},
		open + "&session_id=s1&source=commits":         {400, "invalid_request"},
		open + "&session_id=s1&source=branch&base=x":   {400, "invalid_request"},
		open + "&source=branch":                        {400, "invalid_request"},
		open + "&session_id=other&source=branch":       {400, "invalid_request"},
	} {
		rec := hub.send(target)
		var body struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if rec.Code != want.status || want.code != "" && body.Code != want.code {
			t.Errorf("%s = %d %q, want %d %q", target, rec.Code, body.Code, want.status, want.code)
		}
	}
}

func TestDeliveryRunsListEverySessionOnce(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(strings.Join([]string{
		agentJSON("s2", "2030-01-01T06:00:00Z", ""),
		agentJSON("s1", "2030-01-01T01:00:00Z", `,"released_at":"2030-01-01T05:00:00Z"`),
		agentJSON("s1", "2030-01-01T03:00:00Z", ""),
		agentJSON("rv", "2030-01-01T04:00:00Z", `,"via":"rv_1"`),
		agentJSON("", "2030-01-01T07:00:00Z", `,"start_error":"no such folder"`),
	}, ","), "")
	hub.sessions(map[string]string{
		"s1": row(`,"archived":true`),
		"s2": `{"state":"working","started_at":"2030-01-02T11:00:00Z","updated_at":"2030-01-02T11:30:00Z"}`,
	})
	out := hub.ok("t1/delivery?include=runs")
	runs := out.Runs.Items
	if len(runs) != 4 || out.Runs.Total != 4 {
		t.Fatalf("runs = %+v", runs)
	}
	if r := runs[0]; r.SessionID != "s1" || r.N != 1 || !r.Archived || r.Model != "m-1" || *r.Seconds != 3600 || r.LinkedAt != "2030-01-01T01:00:00Z" {
		t.Errorf("first run = %+v", r)
	}
	if r := runs[1]; r.Role != "review" || r.Reason != "gone" || r.State != "" || r.Seconds != nil {
		t.Errorf("review run, which the list does not know = %+v", r)
	}
	if r := runs[2]; !r.Running || r.EndedAt != "" || *r.Seconds != 3600 {
		t.Errorf("working run = %+v", r)
	}
	if r := runs[3]; r.StartError == "" || r.Reason != "not_started" {
		t.Errorf("run that never started = %+v", r)
	}
	if hub.times("/api/v1/sessions/mac/s1/items") != 0 || out.Usage != nil || out.Diff != nil {
		t.Error("the runs alone read a history or a diff")
	}
}

// The record is written with the hub's own type, so a renamed field fails here and not on the page.
func TestDeliveryCountsSessionsKnownOnlyFromAHandoff(t *testing.T) {
	hub := newFakeHub(t)
	at := time.Date(2030, 1, 1, 3, 0, 0, 0, time.UTC)
	handoffs, err := json.Marshal([]assistantwire.TodoContextHandoff{{
		SourceMachine: "mac", SourceSession: "s1", TargetMachine: "mac", TargetSession: "s2", CreatedAt: at,
	}})
	if err != nil {
		t.Fatal(err)
	}
	hub.on("/api/v1/tasks/t1", `{"task":{"id":"t1","agents":[`+agentJSON("s2", "2030-01-01T04:00:00Z", "")+`]},"handoffs":`+string(handoffs)+`}`)
	hub.sessions(map[string]string{"s1": row(""), "s2": row("")})
	hub.items("s1", `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","in":1000}]}]}`)
	hub.items("s2", `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","in":10}]}]}`)
	out := hub.ok("t1/delivery?include=runs,usage")
	var got []string
	for _, r := range out.Runs.Items {
		got = append(got, r.SessionID+" "+r.LinkedAt)
	}
	if want := []string{"s1 2030-01-01T03:00:00Z", "s2 2030-01-01T04:00:00Z"}; !slices.Equal(got, want) {
		t.Errorf("runs = %v, want %v", got, want)
	}
	if u := out.Usage; u.Partial || u.Total != 2 || u.Counted != 2 || u.Tokens.Input != 1010 {
		t.Errorf("usage = %+v", u)
	}
}

func TestDeliveryUsageAddsUpEveryRework(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(strings.Join([]string{
		agentJSON("s1", "2030-01-01T01:00:00Z", ""), agentJSON("s2", "2030-01-01T02:00:00Z", ""),
		agentJSON("", "2030-01-01T07:00:00Z", `,"start_error":"no"`),
	}, ","), "")
	hub.sessions(map[string]string{"s1": row(""), "s2": row("")})
	hub.answers["/api/v1/sessions/mac/s1/items"] = func(r *http.Request) (int, string) {
		if r.URL.Query().Get("before_seq") == "" {
			// The sub-agent's report repeats with larger counts, and item b comes again on the next page.
			return 200, `{"has_more":true,"items":[
				{"id":"b","seq":10,"usage":[{"model":"vendor/m-1-20300101","in":100,"out":10}]},
				{"id":"c","seq":11,"usage":[{"id":"sub","model":"m-1","in":5}],"fold":{"usage":[{"id":"sub","model":"m-1","in":50}]}}]}`
		}
		return 200, `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","in":1000,"cache_read":10000,"cache_write":100}]},
			{"id":"b","seq":10,"usage":[{"model":"m-1","in":100,"out":10}]}]}`
	}
	hub.items("s2", `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","out":90},{"model":"m-2","in":7}]}]}`)
	hub.prices(flatPrice)
	use := hub.ok("t1/delivery?include=usage").Usage

	if use.Partial || use.Total != 2 || use.Counted != 2 {
		t.Errorf("coverage = %+v", use)
	}
	if want := (tokens{Input: 1157, Output: 100, CacheRead: 10000, CacheWrite: 100, Total: 11357}); *use.Tokens != want {
		t.Errorf("tokens = %+v, want %+v", *use.Tokens, want)
	}
	// 1150 input, 100 output, 10,000 cached and 100 written; m-2 has no price.
	if want := (1150 + 1000 + 1000 + 200) / 1e6; use.CostUSD == nil || abs(*use.CostUSD-want) > 1e-12 || !use.CostPartial {
		t.Errorf("cost = %v partial %v, want %v", use.CostUSD, use.CostPartial, want)
	}
	if len(use.Runs) != 2 || use.Runs[0].Tokens.Input != 1150 || use.Runs[1].Tokens.Output != 90 || use.Runs[0].CostPartial || !use.Runs[1].CostPartial {
		t.Errorf("runs = %+v", use.Runs)
	}
	if len(use.Models) != 2 || use.Models[0].Model != "m-1" || use.Models[1].CostUSD != nil {
		t.Errorf("models = %+v", use.Models)
	}
}

func abs(f float64) float64 { return max(f, -f) }

func TestDeliveryUsageNeverInventsAZero(t *testing.T) {
	hub := newFakeHub(t)
	sessions := []string{"ok", "offline", "deleted", "silent", "cut"}
	var agents []string
	rows := map[string]string{}
	for i, s := range sessions {
		agents = append(agents, agentJSON(s, fmt.Sprintf("2030-01-01T0%d:00:00Z", i+1), ""))
		rows[s] = row("")
	}
	hub.task(strings.Join(agents, ","), "")
	hub.sessions(rows)
	hub.items("ok", `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","in":100}]}]}`)
	hub.refuse("/api/v1/sessions/mac/offline/items", 503, `{"code":"machine_offline"}`)
	hub.refuse("/api/v1/sessions/mac/deleted/items", 410, `{"code":"conversation_deleted"}`)
	hub.items("silent", `{"items":[{"id":"a","seq":1}]}`)
	hub.answers["/api/v1/sessions/mac/cut/items"] = func(r *http.Request) (int, string) {
		if r.URL.Query().Get("before_seq") != "" {
			return 503, `{"code":"node_reconnecting"}`
		}
		return 200, `{"has_more":true,"items":[{"id":"z","seq":9,"usage":[{"model":"m-1","in":1,"fast":true}]}]}`
	}
	use := hub.ok("t1/delivery?include=usage").Usage
	if !use.Partial || use.Total != 5 || use.Counted != 2 || use.Tokens.Input != 101 {
		t.Errorf("usage = %+v", use)
	}
	want := map[string]string{"ok": "counted ", "offline": "missing offline", "deleted": "missing gone", "silent": "missing not_recorded", "cut": "partial offline"}
	got := map[string]string{}
	for _, r := range use.Runs {
		got[r.SessionID] = r.State + " " + r.Reason
		if r.State == "missing" && (r.Tokens != nil || r.CostUSD != nil) {
			t.Errorf("%s has numbers nobody recorded: %+v", r.SessionID, r)
		}
	}
	if !maps.Equal(got, want) {
		t.Errorf("runs = %v, want %v", got, want)
	}
	if use.CostUSD != nil || !use.CostPartial {
		t.Errorf("without a price list the cost is %v", *use.CostUSD)
	}

	none := newFakeHub(t)
	none.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), "")
	none.sessions(map[string]string{})
	rec := none.send("t1/delivery?include=usage")
	if !strings.Contains(rec.Body.String(), `"sessions_counted":0,"tokens":null,"cost_usd":null`) {
		t.Errorf("a task nothing is known of = %s", rec.Body)
	}
}

func (f *fakeHub) review(answer func(q url.Values) (int, string)) {
	f.answers["/api/v1/machines/mac/git/review"] = func(r *http.Request) (int, string) { return answer(r.URL.Query()) }
}

func hunkOf(lines int) string {
	return `{"old_start":1,"new_start":1,"lines":[` + strings.TrimSuffix(strings.Repeat(`"+x",`, lines), ",") + `]}`
}

func TestDeliveryDiffListsFilesAndOpensOne(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), `,"pr_status":{"url":"https://example.com/pr/1","head_oid":"`+fullSHA+`","checks":"success"}`)
	hub.sessions(map[string]string{"s1": row(`,"cwd":"/work/s1","branch":"feat"`)})
	hub.review(func(q url.Values) (int, string) {
		if q.Get("cwd") != "/work/s1" || q.Get("scope") != "branch" {
			return 400, `{}`
		}
		if q.Has("path") {
			return 200, `{"files":[{"path":"big.go","status":"modified","added":6000,"hunks":[` + hunkOf(6000) + `]}]}`
		}
		return 200, `{"base":{"ref":"origin/main"},"head":{"short":"abc","branch":"feat"},"files":[
			{"path":"a.go","status":"modified","added":2,"deleted":1,"hunks":[` + hunkOf(3) + `]},
			{"path":"big.go","status":"modified","added":6000,"hunks":[` + hunkOf(6000) + `]},
			{"path":"key.pem","status":"added","added":1,"refused":true}]}`
	})
	diff := hub.ok("t1/delivery?include=diff").Diff
	if diff.State != "ok" || diff.Source != "branch" || diff.Base != "origin/main" || diff.Branch != "feat" || diff.Added != 6003 || diff.Deleted != 1 {
		t.Errorf("diff = %+v", diff)
	}
	if f := diff.Files; len(f) != 3 || len(f[0].Hunks) != 1 || f[0].Deferred || !f[1].Deferred || f[1].Hunks != nil || !f[2].Withheld {
		t.Errorf("files = %+v", f)
	}
	if !slices.Equal(diff.Recorded.Commits, []string{fullSHA}) || !strings.Contains(string(diff.Recorded.PRs), "example.com/pr/1") || diff.PR != nil {
		t.Errorf("recorded = %+v", diff.Recorded)
	}
	if hub.times("/api/v1/machines/mac/git/pr") != 0 {
		t.Error("asked for a pull request the task has recorded")
	}
	one := hub.ok("t1/delivery?include=diff&path=big.go&machine_id=mac&session_id=s1&source=branch").Diff
	if len(one.Files) != 1 || !one.Files[0].Truncated || len(one.Files[0].Hunks[0].Lines) != maxFileLines {
		t.Errorf("opened file has %d files, truncated %v", len(one.Files), one.Files[0].Truncated)
	}
}

// A fork's line of work is far ahead of the default branch. A task on it shows its own commits and not the fork.
func TestDeliveryDiffLeavesOutWhatTheBranchHeldBefore(t *testing.T) {
	logged := func(hash, date string) string { return fmt.Sprintf(`{"hash":%q,"date":%q}`, hash, date) }
	mine, last := logged(fullSHA, "2030-01-01T02:00:00+01:00"), logged(otherSHA, "2030-01-01T09:00:00Z")
	fork, base := logged(forkSHA, "2029-12-01T00:00:00Z"), logged(mainSHA, "2029-01-01T00:00:00Z")
	head := func(more string) string { return `,"pr_status":{"head_oid":"` + otherSHA + `"` + more + `}` }
	for name, tc := range map[string]struct {
		facts, log, branches   string
		dirty, gone            bool
		source, compared, base string
	}{
		"commits since the task began": {log: last + "," + mine + "," + fork + "," + base, source: "commits", compared: "commit " + fullSHA + "^", base: "own"},
		"a recorded commit from before it was linked": {facts: head(""), log: logged(otherSHA, "2029-12-30T00:00:00Z") + "," + fork + "," + base,
			source: "commits", compared: "commit " + otherSHA + "^", base: "own"},
		"every commit is the task's":  {log: last + "," + mine + "," + base + "," + fork, source: "branch", compared: "branch ", base: "origin/main"},
		"the log cannot be read":      {source: "branch", compared: "branch ", base: "origin/main"},
		"only files not committed":    {log: fork + "," + base, dirty: true, source: "uncommitted", compared: "uncommitted ", base: "own"},
		"nothing is the task's":       {log: fork + "," + base, source: "branch", compared: "branch ", base: "origin/main"},
		"the pull request's base":     {facts: head(`,"base_oid":"` + forkSHA + `"`), source: "branch", compared: "branch " + forkSHA, base: "own"},
		"the branch it follows":       {branches: `{"name":"feat","upstream":"origin/fork"}`, log: last + "," + fork, source: "branch", compared: "branch origin/fork", base: "origin/fork"},
		"its own copy is no base":     {branches: `{"name":"feat","upstream":"origin/feat"}`, log: last + "," + fork, source: "commits", compared: "commit " + otherSHA + "^", base: "own"},
		"the default branch is known": {branches: `{"name":"feat","upstream":"origin/main"}`, log: last + "," + fork, source: "commits", compared: "commit " + otherSHA + "^", base: "own"},
		"gone, with a base":           {facts: head(`,"base_oid":"` + forkSHA + `"`), gone: true, source: "branch_ref", compared: "branch " + forkSHA, base: "own"},
		"gone, with a commit":         {facts: head(""), gone: true, source: "commit"},
	} {
		t.Run(name, func(t *testing.T) {
			hub := newFakeHub(t)
			hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), tc.facts)
			hub.sessions(map[string]string{"s1": row(`,"cwd":"/work/s1","repo_root":"/repo","branch":"feat"`)})
			compared := ""
			hub.review(func(q url.Values) (int, string) {
				scope, base := q.Get("scope"), q.Get("base")
				if tc.gone && q.Get("cwd") == "/work/s1" {
					return 409, `{"code":"no_folder"}`
				}
				if scope == "session" {
					return 409, `{"code":"no_checkpoint"}`
				}
				if scope == "uncommitted" && !tc.dirty {
					return 200, `{"files":[]}`
				}
				compared = scope + " " + base
				at := `"short":"own","hash":"` + forkSHA + `"`
				if scope == "branch" && base == "" {
					at = `"ref":"origin/main","hash":"` + mainSHA + `"`
				} else if scope == "branch" {
					at += `,"ref":"` + base + `"`
				}
				return 200, `{"base":{` + at + `},"head":{"short":"abc","branch":"feat"},"files":[{"path":"a.go","added":1}]}`
			})
			if tc.log != "" {
				hub.on("/api/v1/machines/mac/git/log", `{"commits":[`+tc.log+`]}`)
			}
			hub.on("/api/v1/machines/mac/git/branches", `{"default":"main","branches":[`+tc.branches+`]}`)
			hub.on("/api/v1/machines/mac/git/show", `{"files":[{"path":"a.go","added":1}]}`)
			diff := hub.ok("t1/delivery?include=diff").Diff
			if diff.State != "ok" || diff.Source != tc.source || diff.Base != tc.base {
				t.Errorf("diff = %+v, want %s from %q", diff, tc.source, tc.base)
			}
			if tc.dirty || tc.source == "commit" || name == "nothing is the task's" {
				return
			}
			if compared != tc.compared {
				t.Errorf("compared %q, want %q", compared, tc.compared)
			}
			// One file is read against the same commit, wherever the branches have moved since.
			hub.ok("t1/delivery?include=diff&path=a.go&machine_id=mac&session_id=s1&source=" + diff.Source + "&base=" + diff.BaseHash)
			want := "commit " + diff.BaseHash
			if tc.gone {
				want = "branch " + diff.BaseHash
			}
			if compared != want {
				t.Errorf("one file compared %q, want %q", compared, want)
			}
		})
	}
}

func TestDeliveryDiffFallsBackBetweenComparisons(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), "")
	hub.sessions(map[string]string{"s1": row(`,"cwd":"/work/s1"`)})
	hub.review(func(q url.Values) (int, string) {
		switch q.Get("scope") {
		case "branch":
			return 409, `{"code":"no_default_branch"}`
		case "session":
			return 200, `{"files":[]}`
		}
		return 200, `{"files":[{"path":"a.go","added":1}]}`
	})
	hub.on("/api/v1/machines/mac/git/pr", `{"branch":"feat","pr":{"url":"https://example.com/pr/2","title":"T","state":"OPEN","checks":[],"checks_state":"failing"}}`)
	diff := hub.ok("t1/delivery?include=diff").Diff
	if diff.State != "ok" || diff.Source != "uncommitted" {
		t.Errorf("diff = %+v", diff)
	}
	if diff.PR == nil || diff.PR.State != "open" || diff.PR.Checks != "failing" {
		t.Errorf("pull request = %+v", diff.PR)
	}
}

func TestDeliveryDiffWithoutItsFolder(t *testing.T) {
	facts := `,"pr_url":"https://example.com/pr/1","pr_status":{"url":"https://example.com/pr/1","state":"merged","head_oid":"` + fullSHA + `"}`
	refused := func(status int, code string) func(url.Values) (int, string) {
		return func(url.Values) (int, string) { return status, `{"code":"` + code + `"}` }
	}
	for name, tc := range map[string]struct {
		review func(url.Values) (int, string)
		show   string
		state  string
		source string
	}{
		"the computer is offline": {review: refused(503, "machine_offline"), state: "offline"},
		"the node reconnects":     {review: refused(503, "node_reconnecting"), state: "offline"},
		"not a repository":        {review: refused(409, "not_git"), state: "no_repo"},
		"the worktree is gone":    {review: refused(409, "no_folder"), state: "no_folder"},
		"an older node":           {review: refused(502, "node_outdated"), state: "outdated"},
		"it takes too long":       {review: refused(504, "timeout"), state: "timeout"},
		"nothing compares":        {review: refused(409, "bad_scope"), state: "unavailable"},
		"no change":               {review: func(url.Values) (int, string) { return 200, `{"files":[]}` }, state: "empty"},
		"the branch is still there": {review: func(q url.Values) (int, string) {
			if q.Get("cwd") == "/repo" && q.Get("target") == "feat" && q.Get("scope") == "branch" {
				return 200, `{"files":[{"path":"a.go","added":1}],"target":{"short":"def"}}`
			}
			return 409, `{"code":"no_folder"}`
		}, state: "ok", source: "branch_ref"},
		"only the commit is there": {review: refused(409, "no_folder"), state: "ok", source: "commit", show: `{"files":[{"path":"a.go","added":1,"deleted":1},{"path":"old.go","deleted":1},{"path":"key.pem","added":3}],
			"diff":"diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1 +1 @@ func a\n--- x\n+y\ndiff --git a/old.go b/old.go\n--- a/old.go\n+++ /dev/null\n@@ -1 +0,0 @@\n-z\n"}`},
	} {
		t.Run(name, func(t *testing.T) {
			hub := newFakeHub(t)
			hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), facts)
			hub.sessions(map[string]string{"s1": row(`,"cwd":"/work/s1","repo_root":"/repo","branch":"feat"`)})
			hub.review(tc.review)
			if tc.show != "" {
				hub.answers["/api/v1/machines/mac/git/show"] = func(r *http.Request) (int, string) {
					if q := r.URL.Query(); q.Get("cwd") != "/repo" || q.Get("hash") != fullSHA {
						return 404, `{}`
					}
					return 200, tc.show
				}
			}
			diff := hub.ok("t1/delivery?include=diff").Diff
			if diff.State != tc.state || diff.Source != tc.source {
				t.Fatalf("diff = %+v, want %s %s", diff, tc.state, tc.source)
			}
			if diff.Recorded.Branch != "feat" || diff.Recorded.PRURL == "" || !slices.Equal(diff.Recorded.Commits, []string{fullSHA}) {
				t.Errorf("recorded = %+v", diff.Recorded)
			}
			if tc.source == "commit" {
				if f := diff.Files; len(f) != 3 || !f[2].Withheld || f[1].Withheld || !slices.Equal(f[0].Hunks[0].Lines, []string{"--- x", "+y"}) || f[1].Hunks[0].Lines[0] != "-z" {
					t.Errorf("files = %+v", f)
				}
				one := hub.ok("t1/delivery?include=diff&path=old.go&machine_id=mac&session_id=s1&source=commit&commit=" + fullSHA).Diff
				if len(one.Files) != 1 || one.Files[0].Path != "old.go" {
					t.Errorf("opened file = %+v", one)
				}
				// A commit the task has not recorded is not read, whoever asks.
				if no := hub.ok("t1/delivery?include=diff&path=old.go&machine_id=mac&session_id=s1&source=commit&commit=" + otherSHA).Diff; no.State != "gone" {
					t.Errorf("another commit = %+v", no)
				}
			}
		})
	}
	hub := newFakeHub(t)
	hub.task("", facts)
	if diff := hub.ok("t1/delivery?include=diff").Diff; diff.State != "unbound" || diff.Recorded.PRURL == "" {
		t.Errorf("a task no session worked on = %+v", diff)
	}
}

func TestDeliveryAnswersEveryPartAtOnce(t *testing.T) {
	hub := newFakeHub(t)
	hub.task(agentJSON("s1", "2030-01-01T01:00:00Z", ""), "")
	hub.sessions(map[string]string{"s1": row("")})
	hub.items("s1", `{"items":[{"id":"a","seq":1,"usage":[{"model":"m-1","in":1}]}]}`)
	hub.review(func(url.Values) (int, string) { return 503, `{"code":"machine_offline"}` })
	out := hub.ok("t1/delivery?include=runs,usage&include=diff,runs")
	if out.Runs == nil || out.Usage == nil || out.Diff == nil || out.Diff.State != "offline" || out.Usage.Partial {
		t.Errorf("delivery = %+v", out)
	}
	if n := hub.times("/api/v1/sessions"); n != 1 {
		t.Errorf("looked the one session up %d times", n)
	}
}

func TestBareModel(t *testing.T) {
	for id, want := range map[string]string{
		"claude-sonnet-4-5-20250929":                   "claude-sonnet-4-5",
		"us.anthropic.claude-sonnet-4-5-20250929-v1:0": "claude-sonnet-4-5",
		"claude-opus-4-1@20250805":                     "claude-opus-4-1",
		"model_api/seed-lite-20261124-1":               "seed-lite",
		"vendor/glm-5.1":                               "glm-5.1",
		"deepseek-v3":                                  "deepseek-v3",
		"m-20250929[1m]":                               "m[1m]",
		"":                                             "",
	} {
		if got := bareModel(id); got != want {
			t.Errorf("bareModel(%q) = %q, want %q", id, got, want)
		}
	}
}

func TestParseUnifiedNamesOddFiles(t *testing.T) {
	files, last := parseUnified("diff --git \"a/t\\303\\251.go\" \"b/t\\303\\251.go\"\nnew file mode 100644\n--- /dev/null\n+++ \"b/t\\303\\251.go\"\n@@ -0,0 +1,2 @@\n+++ one\n+two\n\\ No newline at end of file\n")
	want := []proto.GitHunk{{NewStart: 1, Lines: []string{"+++ one", "+two", `\ No newline at end of file`}}}
	if got := files["té.go"]; last != "té.go" || len(got) != 1 || !slices.Equal(got[0].Lines, want[0].Lines) || got[0].NewStart != 1 {
		t.Errorf("files = %+v, last %q", files, last)
	}
}
