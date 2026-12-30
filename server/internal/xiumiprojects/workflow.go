package xiumiprojects

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/nwverse/persona/server/internal/assistantwire"
)

const (
	workflowPrefix = "wf_"

	maxWorkflows   = 200
	maxStages      = 6
	maxStageName   = 80
	maxPrompt      = 2000
	maxReworks     = 10
	defaultReworks = 2
)

var (
	errBuiltin = errors.New("a built-in workflow cannot be changed; make a copy of it")

	stagePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	rolePattern  = regexp.MustCompile(`^@[a-z0-9_-]{1,24}$`)

	//go:embed workflow_builtin.json
	builtinFile []byte
	builtin     = mustReadBuiltin(builtinFile)
)

// workflow is one template: the stages a task goes through and who accepts the result. The pipeline of the assistant
// runs it; nothing here advances a stage.
type workflow struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Stages      []workflowStage `json:"stages"`
	// MaxReworkRounds is how often a check may send the work back before the pipeline stops for the owner.
	MaxReworkRounds int `json:"max_rework_rounds"`
	// RequireOwnerAcceptance leaves the finished work for the owner instead of letting the supervisor close the task.
	RequireOwnerAcceptance bool   `json:"require_owner_acceptance"`
	CreatedAt              string `json:"created_at,omitempty"`
	UpdatedAt              string `json:"updated_at,omitempty"`
}

type workflowStage struct {
	ID       string                                  `json:"id"`
	Name     string                                  `json:"name"`
	Kind     assistantwire.RolePipelineStageKind     `json:"kind"`
	Role     string                                  `json:"role"`
	ReadOnly bool                                    `json:"readonly"`
	Contract assistantwire.RolePipelineStageContract `json:"contract"`
	// OnRejectStageID is where the verdict "changes" sends the work. The pipeline settles that by the stages' contracts,
	// so it is worked out from them, and a request that names another stage is refused.
	OnRejectStageID string `json:"on_reject_stage_id,omitempty"`
	Prompt          string `json:"prompt,omitempty"`

	// prefer lists a built-in stage's roles, the first choice first: which of them exist is up to each owner's settings.
	prefer []string
}

// workflowEdit is partial like the other edits. CloneOf starts a new workflow from another one's content.
type workflowEdit struct {
	CloneOf                string           `json:"clone_of"`
	Name                   *string          `json:"name"`
	Description            *string          `json:"description"`
	Stages                 *[]workflowStage `json:"stages"`
	MaxReworkRounds        *int             `json:"max_rework_rounds"`
	RequireOwnerAcceptance *bool            `json:"require_owner_acceptance"`
}

type builtinWorkflows struct {
	workflows []workflow
	prompts   map[assistantwire.RolePipelineStageKind]string
	// acceptance is the decision a start records on the task, for its supervisor to follow.
	acceptance acceptanceTexts
	// firstPrompt is what a read-only first Agent is started with: the stage itself reaches it as the next message.
	firstPrompt string
}

type acceptanceTexts struct {
	Question   string `json:"question"`
	Owner      string `json:"owner"`
	Supervisor string `json:"supervisor"`
	Reason     string `json:"reason"`
}

func mustReadBuiltin(raw []byte) builtinWorkflows {
	var file struct {
		Workflows []struct {
			workflow
			Stages []struct {
				workflowStage
				Prefer []string `json:"prefer"`
			} `json:"stages"`
		} `json:"workflows"`
		Prompts     map[assistantwire.RolePipelineStageKind]string `json:"prompts"`
		Acceptance  acceptanceTexts                                `json:"acceptance"`
		FirstPrompt string                                         `json:"first_prompt"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		panic(fmt.Sprintf("the built-in workflows: %v", err))
	}
	out := builtinWorkflows{prompts: file.Prompts, acceptance: file.Acceptance, firstPrompt: file.FirstPrompt}
	for _, w := range file.Workflows {
		for _, s := range w.Stages {
			s.workflowStage.Role, s.workflowStage.prefer = s.Prefer[0], s.Prefer
			w.workflow.Stages = append(w.workflow.Stages, s.workflowStage)
		}
		stages, err := cleanStages(w.workflow.Stages)
		if err != nil {
			panic(fmt.Sprintf("the built-in workflow %s: %v", w.ID, err))
		}
		w.workflow.Stages = stages
		out.workflows = append(out.workflows, w.workflow)
	}
	return out
}

func isBuiltin(id string) bool {
	return slices.ContainsFunc(builtin.workflows, func(w workflow) bool { return w.ID == id })
}

func (st *state) workflow(id string) int {
	return slices.IndexFunc(st.Workflows, func(w workflow) bool { return w.ID == id })
}

// findWorkflow looks among the built-in workflows and the owner's own.
func (st *state) findWorkflow(id string) (workflow, bool) {
	for _, list := range [][]workflow{builtin.workflows, st.Workflows} {
		if i := slices.IndexFunc(list, func(w workflow) bool { return w.ID == id }); i >= 0 {
			w := list[i]
			w.Stages = slices.Clone(w.Stages)
			return w, true
		}
	}
	return workflow{}, false
}

func (st *state) addWorkflow(id string, in workflowEdit, now string) error {
	if len(st.Workflows) >= maxWorkflows {
		return invalid("there can be at most %d workflows", maxWorkflows)
	}
	made := workflow{MaxReworkRounds: defaultReworks, RequireOwnerAcceptance: true}
	if in.CloneOf != "" {
		from, ok := st.findWorkflow(in.CloneOf)
		if !ok {
			return invalid("the workflow to copy does not exist")
		}
		made = from
	}
	if in.Name == nil && made.Name == "" {
		return invalid("a workflow needs a name")
	}
	if in.Stages == nil && len(made.Stages) == 0 {
		return invalid("a workflow needs a stage")
	}
	made.ID, made.CreatedAt = id, now
	st.Workflows = append(st.Workflows, made)
	return st.editWorkflow(id, in, now)
}

func (st *state) editWorkflow(id string, in workflowEdit, now string) error {
	if isBuiltin(id) {
		return errBuiltin
	}
	i := st.workflow(id)
	if i < 0 {
		return errNotFound
	}
	w := &st.Workflows[i]
	if in.Name != nil {
		name, err := cleanName(*in.Name)
		if err != nil {
			return err
		}
		w.Name = name
	}
	if in.Description != nil {
		if utf8.RuneCountInString(*in.Description) > maxPrompt {
			return invalid("the description is longer than %d characters", maxPrompt)
		}
		w.Description = strings.TrimSpace(*in.Description)
	}
	if in.Stages != nil {
		stages, err := cleanStages(*in.Stages)
		if err != nil {
			return err
		}
		w.Stages = stages
	}
	if in.MaxReworkRounds != nil {
		if *in.MaxReworkRounds < 0 || *in.MaxReworkRounds > maxReworks {
			return invalid("the work can be sent back 0 to %d times", maxReworks)
		}
		w.MaxReworkRounds = *in.MaxReworkRounds
	}
	if in.RequireOwnerAcceptance != nil {
		w.RequireOwnerAcceptance = *in.RequireOwnerAcceptance
	}
	w.UpdatedAt = now
	return nil
}

// deleteWorkflow removes one workflow and, in the same write, takes it off the projects that start tasks on it. Tasks
// that ran on it keep what they were started with.
func (st *state) deleteWorkflow(id, now string) error {
	if isBuiltin(id) {
		return errBuiltin
	}
	i := st.workflow(id)
	if i < 0 {
		return errNotFound
	}
	st.Workflows = slices.Delete(st.Workflows, i, i+1)
	for i := range st.Projects {
		if p := &st.Projects[i]; p.DefaultWorkflowID == id {
			p.DefaultWorkflowID, p.UpdatedAt = "", now
		}
	}
	return nil
}

// cleanStages refuses what the pipeline would refuse when a task is started, or would run differently from what the
// workflow says, so a saved workflow can be started.
func cleanStages(in []workflowStage) ([]workflowStage, error) {
	if len(in) == 0 || len(in) > maxStages {
		return nil, invalid("a workflow has 1 to %d stages", maxStages)
	}
	out := slices.Clone(in)
	ids := map[string]bool{}
	for i := range out {
		if id := out[i].ID; id != "" {
			if !stagePattern.MatchString(id) || ids[id] {
				return nil, invalid("stage %d has an id that is not valid or not its own", i+1)
			}
			ids[id] = true
		}
	}
	for i := range out {
		s := &out[i]
		n := i + 1
		for k := n; s.ID == ""; k++ {
			if id := fmt.Sprintf("stage-%d", k); !ids[id] {
				s.ID, ids[id] = id, true
			}
		}
		s.Name = strings.TrimSpace(s.Name)
		if s.Name == "" || utf8.RuneCountInString(s.Name) > maxStageName || strings.ContainsFunc(s.Name, unicode.IsControl) {
			return nil, invalid("stage %d needs a name of at most %d characters", n, maxStageName)
		}
		if !s.Kind.Valid() {
			return nil, invalid("stage %d must investigate, design, implement, verify, review or be custom", n)
		}
		s.Role = strings.ToLower(strings.TrimSpace(s.Role))
		if !rolePattern.MatchString(s.Role) {
			return nil, invalid("stage %d needs a role such as @dev", n)
		}
		s.Prompt = strings.TrimSpace(s.Prompt)
		if utf8.RuneCountInString(s.Prompt) > maxPrompt {
			return nil, invalid("the instructions of stage %d are longer than %d characters", n, maxPrompt)
		}
		if err := cleanContract(out, i); err != nil {
			return nil, err
		}
		target := ""
		if s.Contract.Verdict {
			target = out[rejectStage(contractsOf(out), i)].ID
		}
		if s.OnRejectStageID != "" && s.OnRejectStageID != target {
			return nil, invalid("stage %d can only send the work back to the last stage before it that hands on a commit, or else to the one right before it", n)
		}
		s.OnRejectStageID = target
	}
	return out, nil
}

// cleanContract checks what stage i of stages hands on against what it may do and what the stages before it leave.
func cleanContract(stages []workflowStage, i int) error {
	s, n := &stages[i], i+1
	switch {
	case s.Kind == assistantwire.RoleStageImplement && s.ReadOnly:
		return invalid("stage %d implements, so it must be able to write", n)
	case s.checks() && !s.ReadOnly:
		return invalid("stage %d checks the work, so it must be read-only", n)
	case s.checks() && !s.Contract.Verdict:
		return invalid("stage %d checks the work, so it must hand on a verdict", n)
	case s.Contract == assistantwire.RolePipelineStageContract{}:
		return invalid("stage %d must hand something on", n)
	case s.Contract.Verdict && i == 0:
		return invalid("the first stage has no work before it to give a verdict on")
	case s.Contract.Commit && !s.Contract.Verdict && s.ReadOnly:
		return invalid("stage %d is read-only, so it cannot hand on a commit", n)
	case s.Contract.Commit && s.Contract.Verdict && !slices.ContainsFunc(contractsOf(stages[:i]), producesCommit):
		return invalid("stage %d names the commit it checked, so a stage before it must hand one on", n)
	}
	return nil
}

func (s workflowStage) checks() bool {
	return s.Kind == assistantwire.RoleStageReview || s.Kind == assistantwire.RoleStageVerify
}

func contractsOf(stages []workflowStage) []assistantwire.RolePipelineStageContract {
	out := make([]assistantwire.RolePipelineStageContract, len(stages))
	for i, s := range stages {
		out[i] = s.Contract
	}
	return out
}

func producesCommit(c assistantwire.RolePipelineStageContract) bool { return c.Commit && !c.Verdict }

// rejectStage is the stage the pipeline returns the work to when stage i asks for changes
// (rolepipeline.PreviousProducingStage).
func rejectStage(contracts []assistantwire.RolePipelineStageContract, i int) int {
	for j := i - 1; j >= 0; j-- {
		if producesCommit(contracts[j]) {
			return j
		}
	}
	return max(i-1, 0)
}
