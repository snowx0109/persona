package xiumiprojects

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
)

// schemaVersion is the version of state.json this build writes and the newest it reads.
const schemaVersion = 1

// errUnreadable means state.json exists but cannot be trusted. Writes are refused until someone repairs or moves the
// file, because replacing it would destroy whatever can still be recovered from it.
var errUnreadable = errors.New("the saved projects cannot be read; the file was left untouched")

// state is the whole of state.json and the body of every reply, so a client replaces its copy after each write.
type state struct {
	SchemaVersion int                 `json:"schema_version"`
	Revision      int64               `json:"revision"`
	Folders       []folder            `json:"folders"`
	Projects      []project           `json:"projects"`
	TaskMeta      map[string]taskMeta `json:"task_meta"`
	// Workflows is reserved: it is kept as written and nothing reads into it yet.
	Workflows []json.RawMessage `json:"workflows"`
	ViewPrefs viewPrefs         `json:"view_prefs"`
}

type folder struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ParentID  string `json:"parent_id,omitempty"`
	Order     int    `json:"order"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

type project struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Icon        string   `json:"icon,omitempty"`
	Description string   `json:"description,omitempty"`
	FolderID    string   `json:"folder_id,omitempty"`
	Order       int      `json:"order"`
	Pinned      bool     `json:"pinned,omitempty"`
	ArchivedAt  string   `json:"archived_at,omitempty"`
	DirectionID string   `json:"direction_id,omitempty"`
	RootTodoIDs []string `json:"root_todo_ids"`
	Repos       []repo   `json:"repos"`
	CreatedAt   string   `json:"created_at"`
	UpdatedAt   string   `json:"updated_at"`
}

// repo is a code directory on one of the user's computers. The path is only shown, never opened by the hub.
type repo struct {
	MachineID string `json:"machine_id"`
	Path      string `json:"path"`
}

// taskMeta is what the user set on one task for this view. An empty ProjectID leaves the project to be worked out
// from the task's parents and direction; unfiledProject keeps it out of every project.
type taskMeta struct {
	ProjectID string `json:"project_id,omitempty"`
	StartDate string `json:"start_date,omitempty"`
	DueDate   string `json:"due_date,omitempty"`
	UpdatedAt string `json:"updated_at"`
}

type viewPrefs struct {
	Layout       string   `json:"layout,omitempty"`
	Group        string   `json:"group,omitempty"`
	Lane         string   `json:"lane,omitempty"`
	Sort         string   `json:"sort,omitempty"`
	SortDesc     *bool    `json:"sort_desc,omitempty"` // nil is no choice, which the page draws as descending
	Scale        string   `json:"scale,omitempty"`
	ShowArchived bool     `json:"show_archived,omitempty"`
	Collapsed    []string `json:"collapsed,omitempty"`
}

// loadState reads path. A missing file is the empty state; anything else that is not a readable state of a known
// version is errUnreadable.
func loadState(path string) (state, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return normalized(state{SchemaVersion: schemaVersion}), nil
	}
	if err != nil {
		return state{}, err
	}
	var st state
	if err := json.Unmarshal(raw, &st); err != nil {
		return state{}, fmt.Errorf("%w (%v)", errUnreadable, err)
	}
	if st.SchemaVersion < 1 || st.SchemaVersion > schemaVersion {
		return state{}, fmt.Errorf("%w (schema version %d)", errUnreadable, st.SchemaVersion)
	}
	return normalized(st), nil
}

// normalized makes a state safe to walk whatever its file said: lists are never null, and a folder whose parents are
// missing or form a loop stands at the top level, as does a project in a missing folder.
func normalized(st state) state {
	if st.Folders == nil {
		st.Folders = []folder{}
	}
	if st.Projects == nil {
		st.Projects = []project{}
	}
	if st.TaskMeta == nil {
		st.TaskMeta = map[string]taskMeta{}
	}
	if st.Workflows == nil {
		st.Workflows = []json.RawMessage{}
	}
	for i := range st.Folders {
		if id := st.Folders[i].ParentID; id != "" && (st.folder(id) < 0 || st.within(id, st.Folders[i].ID)) {
			st.Folders[i].ParentID = ""
		}
	}
	for i := range st.Projects {
		p := &st.Projects[i]
		if p.FolderID != "" && st.folder(p.FolderID) < 0 {
			p.FolderID = ""
		}
		if p.RootTodoIDs == nil {
			p.RootTodoIDs = []string{}
		}
		if p.Repos == nil {
			p.Repos = []repo{}
		}
	}
	return st
}

// saveState replaces path, keeping the version before it in path+backupSuffix. The new version must not be lost for
// want of a backup, so a backup that cannot be written is only logged.
func saveState(path string, st state) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if before, err := os.ReadFile(path); err == nil {
		if err := replaceFile(path+backupSuffix, before); err != nil {
			slog.Warn("xiumi projects: the previous state was not backed up", "error", err)
		}
	}
	return replaceFile(path, raw)
}

// replaceFile writes path, readable by its owner only, in one step: a reader or a crash sees the old file or the new
// one, never a part of it.
func replaceFile(path string, raw []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, stateFile+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // gone already once renamed
	_, err = f.Write(raw)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	// Without this the rename itself may be lost in a power cut. Not every file system can sync a directory.
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func (st *state) folder(id string) int {
	return slices.IndexFunc(st.Folders, func(f folder) bool { return f.ID == id })
}

func (st *state) project(id string) int {
	return slices.IndexFunc(st.Projects, func(p project) bool { return p.ID == id })
}

// within says whether folder id is ancestor or lies below it. The walk is bounded by the number of folders, so a loop
// in a hand-edited file ends it.
func (st *state) within(id, ancestor string) bool {
	for range len(st.Folders) + 1 {
		if id == ancestor {
			return true
		}
		i := st.folder(id)
		if i < 0 || st.Folders[i].ParentID == "" {
			return false
		}
		id = st.Folders[i].ParentID
	}
	return false
}
