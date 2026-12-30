package xiumiprojects

import (
	"errors"
	"slices"

	"github.com/nwverse/persona/server/internal/assistantwire"
)

var errNoRole = errors.New("no collaboration role can do this stage")

// resolveRole is the role a stage runs on: the one it names, or the first choice left of a built-in workflow's, when
// the owner still has it, and else the role that fits the stage best. maker is the role that writes the work, which a
// check should differ from: another model finds what the first one overlooked.
func resolveRole(s workflowStage, roles []assistantwire.CollaborationRole, maker *assistantwire.CollaborationRole) (*assistantwire.CollaborationRole, error) {
	able := func(r assistantwire.CollaborationRole) bool { return s.ReadOnly || !r.ReadOnly }
	for _, name := range append([]string{s.Role}, s.prefer...) {
		if i := slices.IndexFunc(roles, func(r assistantwire.CollaborationRole) bool { return string(r.Role) == name && able(r) }); i >= 0 {
			return &roles[i], nil
		}
	}
	best, top := -1, -1
	for i, r := range roles {
		if !able(r) {
			continue
		}
		score := 0
		switch {
		case r.PipelineKind == s.Kind || r.Kind == s.Kind:
			score += 6
		case s.checks() && (r.Kind == assistantwire.RoleStageReview || r.Kind == assistantwire.RoleStageVerify):
			score += 4
		}
		if r.ReadOnly == s.ReadOnly {
			score += 2
		}
		if maker != nil && s.Contract.Verdict && (r.Runtime != maker.Runtime || r.Model != maker.Model) {
			score++
		}
		if score > top {
			best, top = i, score
		}
	}
	if best < 0 {
		return nil, errNoRole
	}
	return &roles[best], nil
}

// resolveRoles gives each stage its role; one is nil where none can do the stage.
func resolveRoles(w workflow, roles []assistantwire.CollaborationRole) []*assistantwire.CollaborationRole {
	out := make([]*assistantwire.CollaborationRole, len(w.Stages))
	var maker *assistantwire.CollaborationRole
	for i, s := range w.Stages {
		out[i], _ = resolveRole(s, roles, maker)
		if producesCommit(s.Contract) {
			maker = out[i]
		}
	}
	return out
}

// compile makes a workflow the pipeline's own start request. A stage names its role and leaves the Agent, the model and
// the worktree to it, so what the owner changes about a role applies to the next start.
func (w workflow) compile(title string, roles []assistantwire.CollaborationRole) (assistantwire.RolePipelineStartRequest, error) {
	reworks := w.MaxReworkRounds
	out := assistantwire.RolePipelineStartRequest{Title: title, MaxReworkRounds: &reworks}
	for i, role := range resolveRoles(w, roles) {
		if role == nil {
			return out, errNoRole
		}
		s := w.Stages[i]
		out.Stages = append(out.Stages, assistantwire.RolePipelineStage{
			ID: assistantwire.RolePipelineStageID(s.ID), Kind: s.Kind, Role: role.Role, ReadOnly: s.ReadOnly,
			Prompt: first(s.Prompt, builtin.prompts[s.Kind]), Contract: s.Contract,
		})
	}
	return out, nil
}
