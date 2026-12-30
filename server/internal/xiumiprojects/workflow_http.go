package xiumiprojects

import (
	"context"
	"net/http"
	"sync"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/i18n"
)

const (
	workflowsPath    = "/api/v1/xiumi/workflows"
	taskWorkflowPath = "/api/v1/xiumi/tasks/{id}/workflow"
)

// whyOff is the answer of a manager whose collaboration roles are switched off, or that has none.
const whyOff = "off"

type workflowService struct {
	*Service
	routes http.Handler
	// starting holds the tasks a start is under way for.
	starting sync.Map
}

// workflowList is every workflow a task can be started on, with the roles they name as the owner has them now.
type workflowList struct {
	Workflows []workflowView                    `json:"workflows"`
	Roles     []assistantwire.CollaborationRole `json:"roles"`
	// RolesMissing says why there are no roles: whyOff, or why they could not be read.
	RolesMissing string `json:"roles_missing,omitempty"`
}

type workflowView struct {
	workflow
	Builtin bool        `json:"builtin,omitempty"`
	Stages  []stageView `json:"stages"`
}

type stageView struct {
	workflowStage
	// RunsAs is the role a start would use now; it differs from Role when that one is gone or cannot do the stage, and
	// is empty when none can.
	RunsAs string `json:"runs_as,omitempty"`
}

// Workflows serves the workflow templates and the workflow one task runs on. routes is the hub's own API behind its
// authentication: the pipeline, the task and the roles are asked there as the caller. The templates are part of the
// same file as the projects, which name one as their default, so both are served by one Service.
func (s *Service) Workflows(routes http.Handler) http.Handler {
	ws := &workflowService{Service: s, routes: routes}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+workflowsPath, func(w http.ResponseWriter, r *http.Request) {
		st, err := s.view()
		if err != nil {
			reply(w, st, "", err)
			return
		}
		roles, missing := readRoles(r.Context(), ws.hub(w, r))
		sendJSON(w, listWorkflows(st, roles, missing))
	})
	mux.HandleFunc("POST "+workflowsPath, func(w http.ResponseWriter, r *http.Request) {
		id := s.newID(workflowPrefix)
		write(s, w, r, id, func(st *state, in workflowEdit, now string) error { return st.addWorkflow(id, in, now) })
	})
	mux.HandleFunc("PATCH "+workflowsPath+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		write(s, w, r, id, func(st *state, in workflowEdit, now string) error {
			if in.CloneOf != "" {
				return invalid("clone_of only makes a new workflow")
			}
			return st.editWorkflow(id, in, now)
		})
	})
	mux.HandleFunc("DELETE "+workflowsPath+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		st, err := s.change(func(st *state, now string) error { return st.deleteWorkflow(id, now) })
		reply(w, st, id, err)
	})
	mux.HandleFunc("GET "+taskWorkflowPath, ws.serveRun)
	mux.HandleFunc("POST "+taskWorkflowPath+"/start", ws.serveStart)
	return mux
}

func (s *workflowService) hub(w http.ResponseWriter, r *http.Request) hubReader {
	return hubReader{routes: s.routes, from: r, lang: i18n.OfWriter(w)}
}

func sendJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store")
	apierr.WriteJSON(w, v)
}

// readRoles are the collaboration roles as they are set up now, and why there are none.
func readRoles(ctx context.Context, hub hubReader) ([]assistantwire.CollaborationRole, string) {
	ctx, stop := context.WithTimeout(ctx, taskWait)
	defer stop()
	var in assistantwire.CollaborationRolesResponse
	if err := hub.get(ctx, "/api/v1/assistant/collaboration-roles", nil, &in); err != nil {
		return []assistantwire.CollaborationRole{}, why(err)
	}
	if len(in.Roles) == 0 {
		return []assistantwire.CollaborationRole{}, whyOff
	}
	return in.Roles, ""
}

func listWorkflows(st state, roles []assistantwire.CollaborationRole, missing string) workflowList {
	out := workflowList{Workflows: []workflowView{}, Roles: roles, RolesMissing: missing}
	for _, list := range [][]workflow{builtin.workflows, st.Workflows} {
		for _, w := range list {
			view := workflowView{workflow: w, Builtin: isBuiltin(w.ID)}
			for i, role := range resolveRoles(w, roles) {
				stage := stageView{workflowStage: w.Stages[i]}
				if role != nil {
					stage.RunsAs = string(role.Role)
				}
				view.Stages = append(view.Stages, stage)
			}
			out.Workflows = append(out.Workflows, view)
		}
	}
	return out
}
