package xiumiprojects

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/nwverse/persona/server/internal/apierr"
)

// maxBody is well over a project with a full description and every list at its limit.
const maxBody = 1 << 20

func (s *Service) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+BasePath+"/state", func(w http.ResponseWriter, _ *http.Request) {
		st, err := s.view()
		reply(w, st, "", err)
	})
	mux.HandleFunc("POST "+BasePath+"/folders", func(w http.ResponseWriter, r *http.Request) {
		id := s.newID(folderPrefix)
		write(s, w, r, id, func(st *state, in folderEdit, now string) error { return st.addFolder(id, in, now) })
	})
	mux.HandleFunc("PATCH "+BasePath+"/folders/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		write(s, w, r, id, func(st *state, in folderEdit, now string) error { return st.editFolder(id, in, now) })
	})
	mux.HandleFunc("DELETE "+BasePath+"/folders/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		st, err := s.change(func(st *state, now string) error { return st.deleteFolder(id, now) })
		reply(w, st, id, err)
	})
	mux.HandleFunc("POST "+BasePath, func(w http.ResponseWriter, r *http.Request) {
		id := s.newID(projectPrefix)
		write(s, w, r, id, func(st *state, in projectEdit, now string) error { return st.addProject(id, in, now) })
	})
	mux.HandleFunc("PATCH "+BasePath+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		write(s, w, r, id, func(st *state, in projectEdit, now string) error { return st.editProject(id, in, now) })
	})
	mux.HandleFunc("DELETE "+BasePath+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		st, err := s.change(func(st *state, now string) error { return st.deleteProject(id, now) })
		reply(w, st, id, err)
	})
	mux.HandleFunc("PATCH "+BasePath+"/tasks/{id}/meta", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		write(s, w, r, id, func(st *state, in taskMetaEdit, now string) error { return st.editTaskMeta(id, in, now) })
	})
	mux.HandleFunc("PUT "+BasePath+"/prefs", func(w http.ResponseWriter, r *http.Request) {
		write(s, w, r, "", func(st *state, in viewPrefs, _ string) error { return st.setPrefs(in) })
	})
	return mux
}

// write decodes the body before the state is locked, so a slow client holds up nobody else.
func write[T any](s *Service, w http.ResponseWriter, r *http.Request, id string, edit func(st *state, in T, now string) error) {
	var in T
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", err)
		return
	}
	st, err := s.change(func(st *state, now string) error { return edit(st, in, now) })
	reply(w, st, id, err)
}

func reply(w http.ResponseWriter, st state, id string, err error) {
	var bad invalidError
	switch {
	case err == nil:
		w.Header().Set("Cache-Control", "no-store")
		apierr.WriteJSON(w, struct {
			// ID names what the request created or changed.
			ID    string `json:"id,omitempty"`
			State state  `json:"state"`
		}{id, st.forReply()})
	case errors.Is(err, errNotFound):
		apierr.WriteCode(w, http.StatusNotFound, "not_found", err)
	case errors.Is(err, errBuiltin):
		apierr.WriteCode(w, http.StatusConflict, "workflow_builtin", err)
	case errors.Is(err, errCycle):
		apierr.WriteCode(w, http.StatusConflict, "folder_cycle", err)
	case errors.Is(err, errProjectChanged):
		apierr.WriteCode(w, http.StatusConflict, "project_changed", err)
	case errors.As(err, &bad):
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", err)
	case errors.Is(err, errUnreadable):
		apierr.WriteCode(w, http.StatusConflict, "projects_unreadable", err)
	default:
		apierr.Write(w, http.StatusInternalServerError, err)
	}
}
