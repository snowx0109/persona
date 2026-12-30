package hub

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	"github.com/nwverse/persona/server/internal/extwire"
)

// The delivery route behind the hub's own authentication: it reads the task over the bus as the caller, passes the
// manager's refusal on, and is closed to every credential but a full device's.
func TestXiumiDeliveryAsksTheManagerAsTheCaller(t *testing.T) {
	h := newTestHub(t)
	h.store = &tokenStore{memStore: *newMemStore(), rows: map[string]db.DeviceToken{}, rev: map[string]bool{}}
	if h.busStore() == nil {
		h.bus.idents = &memIdents{}
	}
	hub := httptest.NewServer(h.routes())
	t.Cleanup(hub.Close)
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
			}
			return assistantwire.HTTPResponse{Status: status, Header: map[string][]string{"Content-Type": {"application/json"}}, Body: []byte(body)}, nil
		})
	requireNoError(t, manager.call("manager.hello", map[string]any{"id": assistantwire.AssistantID, "capabilities": []string{
		assistantwire.CapabilityTaskContracts, assistantwire.CapabilityTaskReadRoutes,
	}}, nil))
	requireNoError(t, manager.call(assistantwire.MethodSnapshot, assistantwire.Snapshot{Epoch: "test", Seq: 1, TasksKernel: true}, nil))

	get := func(role, target string) (int, string) {
		t.Helper()
		token, until := "raw-"+role, time.Now().Add(time.Hour)
		kind := "web"
		if role == roleReadOnly {
			kind = tokenKindReadOnly
		}
		requireNoError(t, h.store.(*tokenStore).CreateDeviceToken(t.Context(), db.DeviceToken{ID: role, Name: role, Kind: kind, Role: role, ExpiresAt: &until}, hashToken(token)))
		req := httptest.NewRequest(http.MethodGet, "/api/v1/xiumi/tasks/"+target, nil)
		req.TLS = &tls.ConnectionState{}
		req.Header = http.Header{"Authorization": {"Bearer " + token}, "X-Persona-Client-Protocol": {"2"}, "X-Persona-Min-Hub-Protocol": {"1"}}
		w := httptest.NewRecorder()
		hub.Config.Handler.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}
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
	if scope := extwire.RouteScopes["GET /api/v1/xiumi/tasks/{id}/delivery"]; scope != "" {
		t.Errorf("an extension may hold %q for the route", scope)
	}
}
