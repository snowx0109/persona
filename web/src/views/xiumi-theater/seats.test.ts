import { describe, expect, it } from "vitest";
import { assignDesks, roleOf } from "./seats";
import type { AgentRole, AgentState, DeskId, TheaterAgent } from "./types";

const agent = (key: string, role: AgentRole = "other", state: AgentState = "working", at = 0): TheaterAgent =>
  ({ key, mid: "m", sid: key, name: key, role, job: "", state, at });
const seats = (workers: TheaterAgent[], before?: Map<string, DeskId>) => {
  const { desks, overflow } = assignDesks(workers, before);
  return { desk2: desks.desk2?.key, desk1: desks.desk1?.key, desk3: desks.desk3?.key, overflow: overflow.map((a) => a.key) };
};

describe("roleOf", () => {
  it.each<[string, string, AgentRole]>([
    ["只读冷审五仓 diff", "Claude", "review"], // i18n-ignore
    ["Review the release", "Claude", "review"],
    ["开发并验证导出功能", "Codex", "build"], // i18n-ignore
    ["修复评审里提到的问题", "Codex", "build"], // i18n-ignore
    ["实测登录流程", "Claude", "test"], // i18n-ignore
    ["Verify the build", "Claude", "test"],
    ["Preview the page", "Codex", "test"],
    ["Weekly notes", "Claude Opus 5.6", "build"],
    ["Weekly notes", "GPT-6.3 Astra", "test"],
    ["Weekly notes", "DeepSeek V4.1", "other"],
  ])("%s on %s → %s", (title, engine, role) => {
    expect(roleOf([title], engine)).toBe(role);
  });

  it("reads the task's title before the session's", () => {
    expect(roleOf(["Audit the login", "Fix the login"], "Claude")).toBe("review");
    expect(roleOf(["Login", "Fix the login"], "Codex")).toBe("build");
    expect(roleOf([undefined, undefined], "")).toBe("other");
  });
});

describe("assignDesks", () => {
  it("leaves every desk empty with nobody at work", () => {
    expect(seats([])).toEqual({ desk2: undefined, desk1: undefined, desk3: undefined, overflow: [] });
  });

  it("seats each at the desk of its role", () => {
    expect(seats([agent("t", "test"), agent("r", "review"), agent("b", "build")])).toEqual({ desk2: "r", desk1: "b", desk3: "t", overflow: [] });
  });

  it("leaves the other desks empty for a single worker", () => {
    expect(seats([agent("b", "build")])).toEqual({ desk2: undefined, desk1: "b", desk3: undefined, overflow: [] });
  });

  it("seats one that waits and says no more by the user, and keeps a reviewer that waits at its own desk", () => {
    expect(seats([agent("w", "other", "waiting")]).desk3).toBe("w");
    expect(seats([agent("r", "review", "waiting")]).desk2).toBe("r");
  });

  it("fills the gaps with those whose desk is taken", () => {
    expect(seats([agent("b1", "build", "working", 3), agent("b2", "build", "working", 2), agent("b3", "build", "working", 1)]))
      .toEqual({ desk1: "b1", desk2: "b2", desk3: "b3", overflow: [] });
  });

  it("takes those that wait first, then the latest at work, and keeps the rest in that order", () => {
    const crowd = [agent("old", "build", "working", 1), agent("new", "build", "working", 9), agent("mid", "test", "working", 5), agent("low", "review", "working", 0), agent("ask", "review", "waiting", 0)];
    expect(seats(crowd)).toEqual({ desk2: "ask", desk1: "new", desk3: "mid", overflow: ["old", "low"] });
  });

  it("keeps one that stays at its desk when another comes or goes", () => {
    const before = new Map<string, DeskId>([["b1", "desk1"], ["b2", "desk2"]]);
    expect(seats([agent("b2", "build", "working", 9), agent("b1", "build", "working", 1)], before)).toMatchObject({ desk1: "b1", desk2: "b2" });
    expect(seats([agent("b2", "build"), agent("r", "review")], before)).toMatchObject({ desk2: "b2", desk1: "r" });
  });

  it("does not depend on the order it is given", () => {
    const crowd = ["a", "b", "c", "d"].map((key) => agent(key));
    expect(seats([...crowd].reverse())).toEqual(seats(crowd));
  });
});
