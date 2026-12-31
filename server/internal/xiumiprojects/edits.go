package xiumiprojects

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	folderPrefix  = "fld_"
	projectPrefix = "prj_"
	// unfiledProject is the project of a task the user took out of every project.
	unfiledProject = "-"

	maxFolders     = 500
	maxProjects    = 1000
	maxTaskMeta    = 20000
	maxListed      = 200
	maxName        = 200
	maxIcon        = 16
	maxDescription = 20000
	maxPath        = 1024
)

var (
	errNotFound = errors.New("not found")
	errCycle    = errors.New("a folder cannot be moved into itself or a folder below it")
	// errProjectChanged refuses an edit made from lists that someone else has replaced since.
	errProjectChanged = errors.New("the project was changed meanwhile; read it again and repeat the edit")

	refPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,199}$`)
	windowsPattern = regexp.MustCompile(`^[A-Za-z]:[\\/]`)

	layouts = []string{"board", "table", "swimlane", "gantt"}
	groups  = []string{"none", "phase", "priority", "machine"}
	lanes   = []string{"priority", "machine", "parent", "project"}
	sorts   = []string{"title", "phase", "priority", "machine", "start", "due", "updated"}
	scales  = []string{"day", "week"}
)

// invalidError is a request the caller can correct; its text says what is wrong.
type invalidError struct{ reason string }

// folderEdit and projectEdit are partial: a nil field stays as it is. Position is the place among the siblings after
// the edit; without one a new or moved item goes last.
type folderEdit struct {
	Name     *string `json:"name"`
	ParentID *string `json:"parent_id"`
	Position *int    `json:"position"`
}

type projectEdit struct {
	Name        *string   `json:"name"`
	Icon        *string   `json:"icon"`
	Description *string   `json:"description"`
	FolderID    *string   `json:"folder_id"`
	Position    *int      `json:"position"`
	Pinned      *bool     `json:"pinned"`
	Archived    *bool     `json:"archived"`
	DirectionID *string   `json:"direction_id"`
	RootTodoIDs *[]string `json:"root_todo_ids"`
	Repos       *[]repo   `json:"repos"`

	DefaultWorkflowID *string `json:"default_workflow_id"`

	// ExpectedListsRevision is the lists_revision of the project that RootTodoIDs and Repos were made from. They replace
	// the stored lists whole, so an edit made from other lists would undo someone's change and is refused. A client from
	// before this check sends none, and its lists are taken as they are.
	ExpectedListsRevision *string `json:"expected_lists_revision"`
}

// taskMetaEdit is partial like the others; an empty string clears the field.
type taskMetaEdit struct {
	ProjectID *string `json:"project_id"`
	StartDate *string `json:"start_date"`
	DueDate   *string `json:"due_date"`
}

func (e invalidError) Error() string { return e.reason }

func invalid(format string, args ...any) error { return invalidError{fmt.Sprintf(format, args...)} }

func (st *state) addFolder(id string, in folderEdit, now string) error {
	if len(st.Folders) >= maxFolders {
		return invalid("there can be at most %d folders", maxFolders)
	}
	if in.Name == nil {
		return invalid("a folder needs a name")
	}
	st.Folders = append(st.Folders, folder{ID: id, CreatedAt: now, Order: len(st.Folders)})
	return st.editFolder(id, in, now)
}

func (st *state) editFolder(id string, in folderEdit, now string) error {
	i := st.folder(id)
	if i < 0 {
		return errNotFound
	}
	f := &st.Folders[i]
	if in.Name != nil {
		name, err := cleanName(*in.Name)
		if err != nil {
			return err
		}
		f.Name = name
	}
	moved := in.ParentID != nil && *in.ParentID != f.ParentID
	if moved {
		parent := *in.ParentID
		if parent != "" && st.folder(parent) < 0 {
			return invalid("the parent folder does not exist")
		}
		if parent != "" && st.within(parent, id) {
			return errCycle
		}
		f.ParentID = parent
	}
	if moved || in.Position != nil {
		st.placeFolders(f.ParentID, id, in.Position)
	}
	f.UpdatedAt = now
	return nil
}

// placeFolders numbers the folders directly in parent from 0, with folder id (none: "") moved to position.
func (st *state) placeFolders(parent, id string, position *int) {
	var siblings []*folder
	for i := range st.Folders {
		if st.Folders[i].ParentID == parent {
			siblings = append(siblings, &st.Folders[i])
		}
	}
	slices.SortStableFunc(siblings, func(a, b *folder) int { return a.Order - b.Order })
	for order, f := range placed(siblings, func(f *folder) bool { return f.ID == id }, position) {
		f.Order = order
	}
}

// deleteFolder removes one folder. What it held moves up to its parent, after what is already there.
func (st *state) deleteFolder(id, now string) error {
	i := st.folder(id)
	if i < 0 {
		return errNotFound
	}
	parent := st.Folders[i].ParentID
	st.Folders = slices.Delete(st.Folders, i, i+1)
	for i := range st.Folders {
		if f := &st.Folders[i]; f.ParentID == id {
			f.ParentID, f.Order, f.UpdatedAt = parent, f.Order+maxFolders, now
		}
	}
	for i := range st.Projects {
		if p := &st.Projects[i]; p.FolderID == id {
			p.FolderID, p.Order, p.UpdatedAt = parent, p.Order+maxProjects, now
		}
	}
	st.placeFolders(parent, "", nil)
	st.placeProjects(parent, "", nil)
	return nil
}

func (st *state) addProject(id string, in projectEdit, now string) error {
	if len(st.Projects) >= maxProjects {
		return invalid("there can be at most %d projects", maxProjects)
	}
	if in.Name == nil {
		return invalid("a project needs a name")
	}
	st.Projects = append(st.Projects, project{
		ID: id, CreatedAt: now, Order: len(st.Projects), RootTodoIDs: []string{}, Repos: []repo{},
	})
	return st.editProject(id, in, now)
}

func (st *state) editProject(id string, in projectEdit, now string) error {
	i := st.project(id)
	if i < 0 {
		return errNotFound
	}
	p := &st.Projects[i]
	if in.ExpectedListsRevision != nil && *in.ExpectedListsRevision != p.listsRevision() {
		return errProjectChanged
	}
	if in.Name != nil {
		name, err := cleanName(*in.Name)
		if err != nil {
			return err
		}
		p.Name = name
	}
	if in.Icon != nil {
		icon := strings.TrimSpace(*in.Icon)
		if utf8.RuneCountInString(icon) > maxIcon || strings.ContainsFunc(icon, unicode.IsControl) {
			return invalid("the icon is too long")
		}
		p.Icon = icon
	}
	if in.Description != nil {
		if utf8.RuneCountInString(*in.Description) > maxDescription {
			return invalid("the description is longer than %d characters", maxDescription)
		}
		p.Description = strings.TrimSpace(*in.Description)
	}
	if in.Pinned != nil {
		p.Pinned = *in.Pinned
	}
	if in.Archived != nil && *in.Archived != (p.ArchivedAt != "") {
		p.ArchivedAt = ""
		if *in.Archived {
			p.ArchivedAt = now
		}
	}
	if in.DirectionID != nil {
		if *in.DirectionID != "" && !refPattern.MatchString(*in.DirectionID) {
			return invalid("the direction is not a valid id")
		}
		p.DirectionID = *in.DirectionID
	}
	if in.RootTodoIDs != nil {
		roots, err := cleanTaskIDs(*in.RootTodoIDs)
		if err != nil {
			return err
		}
		p.RootTodoIDs = roots
	}
	if in.Repos != nil {
		repos, err := cleanRepos(*in.Repos)
		if err != nil {
			return err
		}
		p.Repos = repos
	}
	if in.DefaultWorkflowID != nil {
		if _, ok := st.findWorkflow(*in.DefaultWorkflowID); !ok && *in.DefaultWorkflowID != "" {
			return invalid("the workflow does not exist")
		}
		p.DefaultWorkflowID = *in.DefaultWorkflowID
	}
	moved := in.FolderID != nil && *in.FolderID != p.FolderID
	if moved {
		if *in.FolderID != "" && st.folder(*in.FolderID) < 0 {
			return invalid("the folder does not exist")
		}
		p.FolderID = *in.FolderID
	}
	if moved || in.Position != nil {
		st.placeProjects(p.FolderID, id, in.Position)
	}
	p.UpdatedAt = now
	return nil
}

// listsRevision names what the project's lists hold. It is worked out from them instead of being counted: nothing else
// about the project moves it, and it is right whoever wrote the file, be it a hub from before it or someone by hand.
func (p project) listsRevision() string {
	raw, _ := json.Marshal([]any{p.RootTodoIDs, p.Repos}) // strings only: cannot fail
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

// placeProjects is placeFolders for the projects directly in parent.
func (st *state) placeProjects(parent, id string, position *int) {
	var siblings []*project
	for i := range st.Projects {
		if st.Projects[i].FolderID == parent {
			siblings = append(siblings, &st.Projects[i])
		}
	}
	slices.SortStableFunc(siblings, func(a, b *project) int { return a.Order - b.Order })
	for order, p := range placed(siblings, func(p *project) bool { return p.ID == id }, position) {
		p.Order = order
	}
}

// deleteProject removes one project. Its tasks keep their dates and go back to being filed by parent and direction.
func (st *state) deleteProject(id, now string) error {
	i := st.project(id)
	if i < 0 {
		return errNotFound
	}
	st.Projects = slices.Delete(st.Projects, i, i+1)
	for task, meta := range st.TaskMeta {
		if meta.ProjectID == id {
			meta.ProjectID, meta.UpdatedAt = "", now
			st.setTaskMeta(task, meta)
		}
	}
	return nil
}

func (st *state) editTaskMeta(task string, in taskMetaEdit, now string) error {
	if !refPattern.MatchString(task) {
		return invalid("the task is not a valid id")
	}
	meta, had := st.TaskMeta[task]
	if !had && len(st.TaskMeta) >= maxTaskMeta {
		return invalid("at most %d tasks can carry project details", maxTaskMeta)
	}
	if in.ProjectID != nil {
		if id := *in.ProjectID; id != "" && id != unfiledProject && st.project(id) < 0 {
			return invalid("the project does not exist")
		}
		meta.ProjectID = *in.ProjectID
	}
	if in.StartDate != nil {
		meta.StartDate = *in.StartDate
	}
	if in.DueDate != nil {
		meta.DueDate = *in.DueDate
	}
	for _, day := range []string{meta.StartDate, meta.DueDate} {
		if _, err := time.Parse(time.DateOnly, day); day != "" && err != nil {
			return invalid("dates are written as YYYY-MM-DD")
		}
	}
	// Days in this form sort as text.
	if meta.StartDate != "" && meta.DueDate != "" && meta.DueDate < meta.StartDate {
		return invalid("the due date is before the start date")
	}
	meta.UpdatedAt = now
	st.setTaskMeta(task, meta)
	return nil
}

func (st *state) setTaskMeta(task string, meta taskMeta) {
	if meta.ProjectID == "" && meta.StartDate == "" && meta.DueDate == "" && meta.WorkflowID == "" && meta.AgentStart == "" {
		delete(st.TaskMeta, task)
		return
	}
	st.TaskMeta[task] = meta
}

func (st *state) setPrefs(in viewPrefs) error {
	for _, choice := range []struct {
		name, value string
		known       []string
	}{
		{"layout", in.Layout, layouts}, {"group", in.Group, groups}, {"lane", in.Lane, lanes},
		{"sort", in.Sort, sorts}, {"scale", in.Scale, scales},
	} {
		if choice.value != "" && !slices.Contains(choice.known, choice.value) {
			return invalid("%s must be one of %s", choice.name, strings.Join(choice.known, ", "))
		}
	}
	// A folder deleted since is not worth refusing the rest of the choices for.
	in.Collapsed = slices.DeleteFunc(slices.Clone(in.Collapsed), func(id string) bool { return st.folder(id) < 0 })
	st.ViewPrefs = in
	return nil
}

// placed moves the item match names to position among items (last without one, and never past either end).
func placed[T any](items []T, match func(T) bool, position *int) []T {
	i := slices.IndexFunc(items, match)
	if i < 0 {
		return items
	}
	item := items[i]
	rest := slices.Delete(slices.Clone(items), i, i+1)
	at := len(rest)
	if position != nil {
		at = min(max(*position, 0), len(rest))
	}
	return slices.Insert(rest, at, item)
}

func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", invalid("the name is empty")
	case !utf8.ValidString(name) || strings.ContainsFunc(name, unicode.IsControl):
		return "", invalid("the name has characters that cannot be shown")
	case utf8.RuneCountInString(name) > maxName:
		return "", invalid("the name is longer than %d characters", maxName)
	}
	return name, nil
}

func cleanTaskIDs(ids []string) ([]string, error) {
	out := []string{}
	for _, id := range ids {
		if !refPattern.MatchString(id) {
			return nil, invalid("a root task is not a valid id")
		}
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	if len(out) > maxListed {
		return nil, invalid("a project can have at most %d root tasks", maxListed)
	}
	return out, nil
}

func cleanRepos(repos []repo) ([]repo, error) {
	out := []repo{}
	for _, r := range repos {
		if !refPattern.MatchString(r.MachineID) {
			return nil, invalid("a repository names no valid computer")
		}
		p, err := cleanRepoPath(r.Path)
		if err != nil {
			return nil, err
		}
		if r.Path = p; !slices.Contains(out, r) {
			out = append(out, r)
		}
	}
	if len(out) > maxListed {
		return nil, invalid("a project can have at most %d repositories", maxListed)
	}
	return out, nil
}

// cleanRepoPath takes an absolute path of a computer that may run another system than the hub, so it follows both
// systems' forms instead of this one's filepath rules.
func cleanRepoPath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if len(p) > maxPath || !utf8.ValidString(p) || strings.ContainsFunc(p, unicode.IsControl) {
		return "", invalid("a repository path is not valid")
	}
	windows := windowsPattern.MatchString(p)
	if !windows && !strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "~/") {
		return "", invalid("a repository path must be absolute")
	}
	separators := "/"
	if windows {
		separators = `/\`
	}
	if slices.Contains(strings.FieldsFunc(p, func(r rune) bool { return strings.ContainsRune(separators, r) }), "..") {
		return "", invalid("a repository path cannot contain ..")
	}
	if windows {
		return p, nil
	}
	return path.Clean(p), nil
}
