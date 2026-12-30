import { describe, expect, it } from "vitest";
import type { Item } from "../../lib/types";
import { shownSteps, stepsOf, withOlder } from "./replay";

const item = (id: string, over: Partial<Item>): Item => ({ id, seq: 1, role: "assistant", kind: "text", ...over });
const call = (id: string, tool_name: string, tool_input: Record<string, unknown>) => item(id, { kind: "tool_use", tool_use_id: id, tool_name, tool_input });
const result = (id: string, text: string, over: Partial<Item> = {}) => item(`${id}-r`, { kind: "tool_result", tool_use_id: id, text, ...over });

describe("the steps of a run", () => {
  const items = [
    item("p", { role: "user", text: "Fix the test\nplease" }),
    item("th", { kind: "thinking", text: "Look first" }),
    call("sh", "Bash", { command: "go test ./...\necho done" }),
    call("rd", "Read", { file_path: "/work/a.go" }),
    result("rd", "package a"),
    result("sh", "FAIL", { outcome: { exit_code: 1 } }),
    call("ed", "Edit", { file_path: "/work/a.go", old_string: "a\nb", new_string: "c" }),
    result("ed", "no such text", { is_error: true, full_size: 90_000 }),
    call("gr", "Grep", { pattern: "TODO" }),
    call("mcp", "mcp__github__create_issue", { title: "Bug" }),
    item("empty", { text: "  " }),
    item("gone", { text: "taken back", withdrawn: true }),
    item("r", { text: "Done." }),
  ];
  const steps = stepsOf(items);

  it("joins each result to its call, whatever came between", () => {
    expect(steps.map((s) => [s.id, s.kind])).toEqual([["p", "prompt"], ["th", "thought"], ["sh", "command"], ["rd", "read"], ["ed", "edit"], ["gr", "search"], ["mcp", "tool"], ["r", "reply"]]);
    expect(steps[2]).toMatchObject({ title: "go test ./...", input: "go test ./...\necho done", output: "FAIL", failed: true, exit: 1, open: false });
    expect(steps[4]).toMatchObject({ input: "- a\n- b\n+ c", failed: true, cut: true });
    expect(steps[5]).toMatchObject({ open: true });
    expect(steps[3].failed).toBeUndefined();
  });

  it("filters by kind and by failure", () => {
    const ids = (filter: Parameters<typeof shownSteps>[1]) => shownSteps(steps, filter).map((s) => s.id);
    expect(ids("command")).toEqual(["sh"]);
    expect(ids("files")).toEqual(["rd", "ed"]);
    expect(ids("search")).toEqual(["gr"]);
    expect(ids("failed")).toEqual(["sh", "ed"]);
    expect(ids("all")).toHaveLength(8);
  });

  it("keeps a result whose call is on an earlier page, and joins them once that is read", () => {
    const late = [result("sh", "ok", { outcome: { exit_code: 0 } }), item("r", { text: "Done." })];
    expect(stepsOf(late).map((s) => s.id)).toEqual(["sh-r", "r"]);
    const both = withOlder([call("sh", "Bash", { command: "ls" }), late[0]], late);
    expect(both).toHaveLength(3);
    expect(stepsOf(both).map((s) => [s.id, s.output])).toEqual([["sh", "ok"], ["r", "Done."]]);
  });
});
