// Who sits where. Pure, so that the rules can be read and tested without a page.
import type { AgentRole, DeskId, TheaterAgent } from "./types";

/** In the order they fill. */
export const DESKS: readonly DeskId[] = ["desk2", "desk1", "desk3"];

const ROLE_DESK: Record<Exclude<AgentRole, "other">, DeskId> = { review: "desk2", build: "desk1", test: "desk3" };
const ROLE_WORDS: readonly [Exclude<AgentRole, "other">, RegExp][] = [
  ["review", /\b(?:code[- ]?review|review(?:er|ing|s)?|audit(?:ing)?|read[- ]?only|research|investigat\w*|analy[sz]\w*)\b|冷审|盲审|评审|审查|审阅|审核|复核|只读|调研|排查|梳理|分析|レビュー|監査|調査/i], // i18n-ignore: words in task titles
  ["build", /\b(?:implement\w*|develop\w*|build(?:ing)?|cod(?:e|ing)|fix(?:es|ing)?|refactor\w*|feat(?:ure)?|migrat\w*|rewrit\w*)\b|开发|实现|编码|修复|重构|接入|迁移|改造|搭建|実装|開発|修正/i], // i18n-ignore: words in task titles
  ["test", /\b(?:test(?:s|ing)?|e2e|qa|verif\w*|validat\w*|smoke|regression)\b|实测|测试|验证|验收|点测|回归|联调|テスト|検証/i], // i18n-ignore: words in task titles
];

/** What an Agent was sent to do. The first word that says it decides ("Fix what the review found" is a fix), the
 *  task's title before the session's; without one its model or engine does. */
export function roleOf(titles: readonly (string | undefined)[], engine: string): AgentRole {
  for (const title of titles) {
    if (!title) continue;
    let role: AgentRole | undefined;
    let first = Infinity;
    for (const [candidate, words] of ROLE_WORDS) {
      const at = title.search(words);
      if (at >= 0 && at < first) [role, first] = [candidate, at];
    }
    if (role) return role;
  }
  if (/codex|gpt/i.test(engine)) return "test";
  return /claude|opus/i.test(engine) ? "build" : "other";
}

/** The desk an Agent goes to when it is free; one that waits for the user and says no more sits by the user's side. */
function wantedDesk(agent: TheaterAgent): DeskId | undefined {
  if (agent.role !== "other") return ROLE_DESK[agent.role];
  return agent.state === "waiting" ? "desk3" : undefined;
}

/** The most pressing first: waiting for the user, at work, then the latest to start. */
export function byPriority(a: TheaterAgent, b: TheaterAgent): number {
  return Number(b.state === "waiting") - Number(a.state === "waiting") || b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export interface Seating {
  desks: Partial<Record<DeskId, TheaterAgent>>;
  /** The workers without a desk, the most pressing first. */
  overflow: TheaterAgent[];
}

/** The three most pressing workers at the desks. One that stays keeps the desk it had (`before`: desk by Agent key), so
 *  nobody changes places because somebody else moved; then each goes to its role's desk, and the rest fill the gaps. */
export function assignDesks(workers: readonly TheaterAgent[], before: ReadonlyMap<string, DeskId> = new Map()): Seating {
  const ranked = [...workers].sort(byPriority);
  const seated = ranked.slice(0, DESKS.length);
  const desks: Seating["desks"] = {};
  const place = (agents: TheaterAgent[], desk: (agent: TheaterAgent) => DeskId | undefined) => agents.filter((agent) => {
    const at = desk(agent);
    if (!at || desks[at]) return true;
    desks[at] = agent;
    return false;
  });
  let left = place(seated, (agent) => before.get(agent.key));
  left = place(left, wantedDesk);
  place(left, () => DESKS.find((desk) => !desks[desk]));
  return { desks, overflow: ranked.slice(DESKS.length) };
}
