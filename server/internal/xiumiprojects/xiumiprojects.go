// Package xiumiprojects keeps the personal project view over Core Tasks: a folder tree, the projects in it, which
// project and dates a task was given by hand, and how the page was last arranged.
//
// It owns presentation metadata only. Tasks stay in the Core Task store and are named here by id, so nothing in this
// package can change, close or delete one. The whole state is one JSON file that is replaced atomically, which keeps
// the feature out of the database schema.
//
//persona:layer application
package xiumiprojects

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// BasePath is where the hub mounts the handler; every route is this path or below it.
const BasePath = "/api/v1/xiumi/projects"

// dirName is the feature's directory in the Persona home, stateFile its only durable file. The version before the last
// write stands beside it with backupSuffix; nothing reads it, it is there to be put back by hand.
const (
	dirName      = "xiumi-projects"
	stateFile    = "state.json"
	backupSuffix = ".bak"
)

// Service answers the project view's routes over one state file. Its lock serializes every read-modify-write, so
// one process must own one home through one Service.
type Service struct {
	mu    sync.Mutex
	path  string
	now   func() time.Time
	newID func(prefix string) string

	projects http.Handler
}

// NewHandler serves the routes under BasePath with the state kept in home (the Persona data directory). Nothing is
// created on disk until the first write.
func NewHandler(home string) *Service {
	return newService(home, time.Now, randomID)
}

// ServeHTTP answers the routes under BasePath.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.projects.ServeHTTP(w, r) }

func newService(home string, now func() time.Time, newID func(string) string) *Service {
	s := &Service{path: filepath.Join(home, dirName, stateFile), now: now, newID: newID}
	s.projects = s.handler()
	return s
}

func randomID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

// view reads the current state.
func (s *Service) view() (state, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return loadState(s.path)
}

// change applies edit to the state on disk and stores the result. A failed edit or an unreadable file leaves the file
// exactly as it was.
func (s *Service) change(edit func(st *state, now string) error) (state, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := loadState(s.path)
	if err != nil {
		return state{}, err
	}
	if err := edit(&st, s.now().UTC().Format(time.RFC3339)); err != nil {
		return state{}, err
	}
	st.Revision++
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return state{}, err
	}
	if err := saveState(s.path, st); err != nil {
		return state{}, err
	}
	return st, nil
}
