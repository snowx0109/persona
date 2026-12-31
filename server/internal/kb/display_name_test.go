package kb

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Regression tests for #5824: models copied the shown form of a known project (「名字（别名、…）：一句话」) as its
// name, which made new projects that dedupe then merged the real ones into. All names are placeholders.

func TestDisplayBases(t *testing.T) {
	cases := map[string][]string{
		"Alpha 发布（阿尔法、AlphaRelease）":  {"Alpha 发布"},
		"Alpha 发布（阿尔法、甲）（Beta 迁移、贝塔）": {"Alpha 发布（阿尔法、甲）", "Alpha 发布"},
		"Alpha 发布（阿尔法）：灰度推进中":         {"Alpha 发布（阿尔法）", "Alpha 发布"},
		"Alpha 发布": nil,
		"(只有括号)":   nil,
	}
	for in, want := range cases {
		got := displayBases(in)
		if len(got) != len(want) {
			t.Fatalf("%q: %q, want %q", in, got, want)
		}
		for i := range got {
			if got[i] != want[i] {
				t.Fatalf("%q: %q, want %q", in, got, want)
			}
		}
	}
}

func TestShownName(t *testing.T) {
	cases := map[string]string{
		"Alpha 发布（阿尔法、AlphaRelease）": "Alpha 发布",
		"Alpha 发布（阿尔法、甲）（贝塔、乙）":      "Alpha 发布",
		"Alpha 发布（阿尔法）：灰度推进中":        "Alpha 发布（阿尔法）",
		"会议分身（内置版）":                  "会议分身（内置版）",   // one group without 、 can be a real name
		"无（示例群、另一个群）":                "无（示例群、另一个群）", // what is left would be too generic
		"Beta 迁移":                    "Beta 迁移",
	}
	for in, want := range cases {
		if got := shownName(in); got != want {
			t.Fatalf("%q: %q, want %q", in, got, want)
		}
	}
}

// A mention named in the shown form finds the project it shows and makes no new one.
func TestEvolveProjectShownFormFindsTheProject(t *testing.T) {
	e := testEngine(t, nil)
	_ = e.Store.PutProject(&Project{Slug: "alpha", Name: "Alpha 发布", Aliases: []string{"阿尔法", "甲"}, Status: "active"})
	_ = e.Store.PutProject(&Project{Slug: "beta", Name: "Beta 迁移", Status: "active"})
	c := &Chat{ID: "lark-f1", Kind: "group", Name: "示例群"}
	now := time.Now().UTC()
	for _, name := range []string{"Alpha 发布（阿尔法、甲）", "Alpha 发布（阿尔法、甲）（Beta 迁移、贝塔）", "Alpha 发布（阿尔法、甲）：灰度推进中"} {
		if slug := e.evolveProject(name, "short", nil, "", c, true, "进展", now, now); slug != "alpha" {
			t.Fatalf("%q -> %q", name, slug)
		}
	}
	if n := len(e.Store.Projects()); n != 2 {
		t.Fatalf("%d projects", n)
	}
	alpha, _ := e.Store.Project("alpha")
	for _, a := range alpha.Aliases {
		if a != "阿尔法" && a != "甲" {
			t.Fatalf("alpha took %q", a)
		}
	}
	// A new project named in the shown form gets the bare name.
	if slug := e.evolveProject("Gamma 上线（伽马、丙）", "short", nil, "", c, true, "", now, now); slug != Slug("Gamma 上线") {
		t.Fatalf("new project slug %q", slug)
	}
	// A generic base does not stand for the project named by it.
	_ = e.Store.PutProject(&Project{Slug: "无", Name: "无", Status: "active"})
	if p := e.FindProject("无（示例群）"); p != nil {
		t.Fatalf("无（示例群） -> %s", p.Slug)
	}
}

// Dedupe does not ask about (or merge) a project and one named in its shown form.
func TestDedupeSkipsShownFormPairs(t *testing.T) {
	m := &captureModel{reply: `{"same":true,"sure":true,"keep":"A","reason":"同一件事"}`}
	e := testEngine(t, m)
	people := []string{"p1", "p2", "p3"}
	_ = e.Store.PutProject(&Project{Slug: "copy", Name: "Alpha 发布（阿尔法、甲）", People: people, Status: "active"})
	_ = e.Store.PutProject(&Project{Slug: "alpha", Name: "Alpha 发布", People: people, Status: "active"})
	if n := e.DedupeProjects(context.Background(), 4); n != 0 {
		t.Fatalf("merged %d", n)
	}
	if len(m.calls) != 0 {
		t.Fatalf("asked the model %d times", len(m.calls))
	}
	for _, s := range []string{"copy", "alpha"} {
		if p, _ := e.Store.Project(s); !p.Live() {
			t.Fatalf("%s merged", s)
		}
	}
}

// Every step that writes a project tells the index its new time: the recent list looks there first.
func TestEvolveProjectIndexesWhatItWrites(t *testing.T) {
	e := testEngine(t, nil)
	_ = e.Store.PutProject(&Project{Slug: "alpha", Name: "Alpha", Status: "active"})
	indexed := map[string]time.Time{}
	e.Index = func(kind, id, _ string, _ Tagging, _ string, updated time.Time) { indexed[kind+"/"+id] = updated }
	now := time.Now().UTC()
	e.evolveProject("Alpha", "short", nil, "", &Chat{ID: "c1", Kind: "group", Name: "Group"}, true, "progress", now, now)
	if p, ok := e.Store.Project("alpha"); !ok || !indexed["projects/alpha"].Equal(p.Updated) {
		t.Fatalf("indexed %v, the file says %v", indexed, p.Updated)
	}
}

// A write that fails leaves the index as it was: a row must not tell of a change the file does not have.
func TestFailedProjectWriteLeavesTheIndexAlone(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root writes anywhere")
	}
	now, chat := time.Now().UTC(), &Chat{ID: "c1", Kind: "group", Name: "Group"}
	evolve := func(t *testing.T, e *Engine) {
		e.evolveProject("Alpha", "short", nil, "", chat, true, "progress", now, now)
	}
	for name, tc := range map[string]struct {
		project Project
		locked  []string
		write   func(*testing.T, *Engine)
	}{
		"evolved":        {Project{}, []string{"projects/alpha"}, evolve},
		"reference only": {Project{Mode: referenceOnly}, []string{"projects/alpha"}, evolve},
		"items tagged": {Project{}, []string{"projects/alpha", "docs"}, func(t *testing.T, e *Engine) {
			if _, err := e.TagItems(t.Context(), 1); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(name, func(t *testing.T) {
			e := testEngine(t, &captureModel{reply: `{"items":[{"id":"docs/one","importance":"P2","relevance":80,"project":"Alpha"}]}`})
			logs := &[]string{}
			e.Logf = func(f string, a ...any) { *logs = append(*logs, fmt.Sprintf(f, a...)) }
			p := tc.project
			p.Slug, p.Name, p.Status = "alpha", "Alpha", "active"
			if err := errors.Join(e.Store.PutProject(&p), e.Store.PutItem(&Item{Kind: KindDoc, ID: "one", Title: "Agenda", Content: "v1"})); err != nil {
				t.Fatal(err)
			}
			indexed := []string{}
			e.Index = func(kind, id, _ string, _ Tagging, _ string, _ time.Time) { indexed = append(indexed, kind+"/"+id) }
			for _, dir := range tc.locked {
				dir = filepath.Join(e.Store.Dir, dir)
				if err := os.Chmod(dir, 0o555); err != nil {
					t.Fatal(err)
				}
				defer func() { _ = os.Chmod(dir, 0o700) }()
			}
			tc.write(t, e)
			if len(indexed) != 0 {
				t.Fatalf("indexed %v though nothing was written", indexed)
			}
			if !strings.Contains(strings.Join(*logs, "\n"), "permission denied") {
				t.Fatalf("the failure was not told: %q", *logs)
			}
		})
	}
}

// A project forgotten while a step held a copy of it is not written again, and gets no row either.
func TestForgottenProjectIsNotIndexed(t *testing.T) {
	e := testEngine(t, nil)
	p := &Project{Slug: "alpha", Name: "Alpha", Status: "active"}
	if err := e.putIndexedProject(p); err != nil {
		t.Fatal(err)
	}
	held, _ := e.Store.Project("alpha")
	if err := os.RemoveAll(filepath.Dir(e.Store.entityPath(KindProject, "alpha"))); err != nil {
		t.Fatal(err)
	}
	e.Index = func(kind, id, _ string, _ Tagging, _ string, _ time.Time) { t.Errorf("indexed %s/%s", kind, id) }
	if err := e.putIndexedProject(held); err != nil {
		t.Fatal(err)
	}
}
