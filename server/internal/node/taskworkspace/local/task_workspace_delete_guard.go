package local

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"github.com/nwverse/persona/server/internal/localpath"
	"github.com/nwverse/persona/server/internal/node/taskworkspace/local/managedworkspace"
	"github.com/nwverse/persona/server/internal/taskworkspace"
)

// Engine workspace deletion resolves native IDs first. Check those physical
// targets against node receipts even when an old client knows only a native ID.
func (n *Service) GuardBackendDeletion(path string) error {
	if n.dir == "" {
		return nil
	}
	control, err := n.ControlDir("task-workspaces")
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(control)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	target := realPath(path)
	stores := filepath.Join(control, managedworkspace.StoreDirectory)
	if localpath.IsInsideOrEqual(target, stores) || localpath.IsInsideOrEqual(stores, target) {
		if _, err := os.Lstat(stores); !errors.Is(err, os.ErrNotExist) {
			return taskworkspace.Failure("resource_conflict", "cleanup", "", "", stores)
		}
	}
	for _, entry := range entries {
		if !entry.IsDir() || entry.Name() == managedworkspace.StoreDirectory {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(control, entry.Name(), "receipt.json"))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		var j journal
		if err = json.Unmarshal(raw, &j); err != nil {
			return err
		}
		for owned, identity := range j.Identities {
			if j.State == "removed" && (j.Cleanup == nil || !slices.Contains(j.Cleanup.RetainedPaths, owned)) {
				continue
			}
			ownedReal := realPath(owned)
			if !localpath.IsInsideOrEqual(target, ownedReal) && !localpath.IsInsideOrEqual(ownedReal, target) {
				continue
			}
			if id, err := FileID(owned); err == nil && id == identity {
				return taskworkspace.Failure("resource_conflict", "cleanup", j.OperationID, "", owned)
			}
		}
	}
	return nil
}

// PrepareCheckoutRemoval checks that path may go at all, and first puts a
// checkout back there that an interrupted removal left at its sibling name.
// path is the one the request named, before anything resolved it.
func (n *Service) PrepareCheckoutRemoval(path string) error {
	if managedworkspace.NotLink(path) != nil {
		return worktreeRefusal("not_our_worktree", "this folder is not a worktree Persona made", refusalData{})
	}
	if err := n.GuardBackendDeletion(path); err != nil {
		return err
	}
	if err := managedworkspace.RestoreInterruptedRemoval(path); err != nil {
		return worktreeRefusal("worktree_failed", err.Error(), refusalData{})
	}
	return nil
}
