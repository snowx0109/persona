package hub

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	"github.com/nwverse/persona/server/internal/extwire"
)

// The routes about one task behind the hub's own authentication: they ask the manager over the bus as the caller and
// pass its refusal on. They and the workflow templates are closed to every credential but a full device's.
func TestXiumiDeliveryAsksTheManagerAsTheCaller(t *testing.T) {
	h := newTestHub(t)
	h.store = &tokenStore{memStore: *newMemStore(), rows: map[string]db.DeviceToken{}, rev: map[string]bool{}}
	if h.busStore() == nil {
		h.bus.idents = &memIdents{}
	}
	hub := httptest.NewServer(h.routes())
	t.Cleanup(hub.Close)
	var started atomic.Int32
	manager := dialRawBusWith(t, hub, busToken(t, h, assistantwire.AssistantID, "assistant"),
		func(_ context.Context, method string, params json.RawMessage) (any, error) {
			var req assistantwire.HTTPRequest
			if method != assistantwire.MethodHTTP || json.Unmarshal(params, &req) != nil {
				return map[string]any{}, nil
			}
			status, body := http.StatusNotFound, `{"error":"no such task","code":"task_not_found"}`
			switch req.Path {
			case "/api/v1/tasks/t1":
				status, body = http.StatusOK, `{"task":{"id":"t1","title":"Ship it","notes":""},"criteria":[]}`
			case "/api/v1/tasks/t1/timeline":
				status, body = http.StatusOK, `{"events":[{"kind":"created","at":"2030-01-01T00:00:00Z"}]}`
			case "/api/v1/todos/t1/pipeline":
				body = `{"error":"no pipeline","code":"pipeline_not_found"}`
				if req.Method == http.MethodPost {
					started.Add(1)
					status, body = http.StatusOK, `{"pipeline":{"todo_id":"t1","state":"running","stages":[{"id":"fix"}],"created_at":"2030-01-01T00:00:00Z"}}`
				}
			case "/api/v1/assistant/collaboration-roles":
				status, body = http.StatusOK, `{"roles":[{"role":"@dev","kind":"implement"}]}`
			}
			return assistantwire.HTTPResponse{Status: status, Header: map[string][]string{"Content-Type": {"application/json"}}, Body: []byte(body)}, nil
		})
	requireNoError(t, manager.call("manager.hello", map[string]any{"id": assistantwire.AssistantID, "capabilities": []string{
		assistantwire.CapabilityTaskContracts, assistantwire.CapabilityTaskReadRoutes,
	}}, nil))
	requireNoError(t, manager.call(assistantwire.MethodSnapshot, assistantwire.Snapshot{Epoch: "test", Seq: 1, TasksKernel: true}, nil))

	send := func(method, role, target, body string) (int, string) {
		t.Helper()
		token, until := "raw-"+role, time.Now().Add(time.Hour)
		kind := "web"
		if role == roleReadOnly {
			kind = tokenKindReadOnly
		}
		requireNoError(t, h.store.(*tokenStore).CreateDeviceToken(t.Context(), db.DeviceToken{ID: role, Name: role, Kind: kind, Role: role, ExpiresAt: &until}, hashToken(token)))
		req := httptest.NewRequest(method, "/api/v1/xiumi/"+target, strings.NewReader(body))
		req.TLS = &tls.ConnectionState{}
		req.Header = http.Header{"Authorization": {"Bearer " + token}, "X-Persona-Client-Protocol": {"2"}, "X-Persona-Min-Hub-Protocol": {"1"}}
		w := httptest.NewRecorder()
		hub.Config.Handler.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}
	get := func(role, target string) (int, string) { return send(http.MethodGet, role, "tasks/"+target, "") }
	if code, body := get(roleFull, "t1/delivery?include=runs,usage,diff"); code != http.StatusOK || !strings.Contains(body, `"Ship it"`) ||
		!strings.Contains(body, `"kind":"lifecycle"`) || !strings.Contains(body, `"state":"unbound"`) || strings.Contains(body, `"partial":true`) {
		t.Errorf("full device = %d %s", code, body)
	}
	if code, body := get(roleFull, "none/delivery"); code != http.StatusNotFound || !strings.Contains(body, "task_not_found") {
		t.Errorf("unknown task = %d %s", code, body)
	}
	for _, role := range []string{roleReadOnly, roleAnswer, roleScoped, roleExtension} {
		if code, body := get(role, "t1/delivery"); code != http.StatusForbidden || strings.Contains(body, "tls_required") || strings.Contains(body, "Ship it") {
			t.Errorf("%s = %d %s", role, code, body)
		}
	}
	if code, body := get(roleFull, "t1/workflow"); code != http.StatusOK || !strings.Contains(body, `"state":"not_started"`) || !strings.Contains(body, `"wf_builtin_standard"`) {
		t.Errorf("workflow of a full device = %d %s", code, body)
	}
	const clone, start = `{"clone_of":"wf_builtin_quick","name":"Ours"}`, `{"workflow_id":"wf_builtin_quick"}`
	for _, route := range []struct{ method, target, body string }{
		{http.MethodGet, "tasks/t1/workflow", ""},
		{http.MethodPost, "tasks/t1/workflow/start", start},
		{http.MethodGet, "workflows", ""},
		{http.MethodPost, "workflows", clone},
		{http.MethodPatch, "workflows/wf_1", clone},
		{http.MethodDelete, "workflows/wf_1", ""},
	} {
		for _, role := range []string{roleReadOnly, roleAnswer, roleScoped, roleExtension} {
			if code, body := send(route.method, role, route.target, route.body); code != http.StatusForbidden || strings.Contains(body, "tls_required") || strings.Contains(body, "wf_") {
				t.Errorf("%s %s as %s = %d %s", route.method, route.target, role, code, body)
			}
		}
	}
	if n := started.Load(); n != 0 {
		t.Errorf("a refused caller started %d pipelines", n)
	}
	if code, body := send(http.MethodPost, roleFull, "workflows", clone); code != http.StatusOK || !strings.Contains(body, `"Ours"`) {
		t.Errorf("a full device's copy = %d %s", code, body)
	}
	if code, body := send(http.MethodPost, roleFull, "tasks/t1/workflow/start", start); code != http.StatusOK || started.Load() != 1 {
		t.Errorf("a full device's start = %d %s, %d started", code, body, started.Load())
	}
	for _, route := range []string{"GET /api/v1/xiumi/tasks/{id}/delivery", "GET /api/v1/xiumi/tasks/{id}/workflow", "POST /api/v1/xiumi/tasks/{id}/workflow/start", "/api/v1/xiumi/workflows", "/api/v1/xiumi/workflows/"} {
		if scope := extwire.RouteScopes[route]; scope != "" {
			t.Errorf("an extension may hold %q for %s", scope, route)
		}
	}
}
