// A session's items as the steps of a run: what was asked, what the Agent said, and each tool call with its result.
import { canonicalTool } from "../../lib/compatibility";
import { readPersonaToolCall } from "../../lib/persona-tool-call";
import { toolChip } from "../../lib/tool-chips";
import { humanizeTool } from "../../lib/turns";
import type { Item } from "../../lib/types";

export type StepKind = "command" | "read" | "edit" | "search" | "tool" | "prompt" | "reply" | "thought" | "notice";

export interface Step {
  id: string;
  kind: StepKind;
  at?: string;
  /** The tool's name; empty for words. */
  tool?: string;
  /** What the line says before it is opened. */
  title: string;
  input?: string;
  output?: string;
  failed?: boolean;
  exit?: number;
  /** The call has no result yet. */
  open?: boolean;
  /** The hub sent only the start of the output. */
  cut?: boolean;
}

/** The choices above the timeline, each the kinds it shows. */
export const STEP_FILTERS = {
  all: undefined,
  command: ["command"],
  files: ["read", "edit"],
  search: ["search"],
  failed: undefined,
} satisfies Record<string, StepKind[] | undefined>;
export type StepFilter = keyof typeof STEP_FILTERS;

const KINDS: Record<string, StepKind> = {
  Bash: "command", BashOutput: "command", exec_command: "command", shell: "command", local_shell: "command", write_stdin: "command", KillShell: "command",
  Read: "read", NotebookRead: "read", LS: "read", view_image: "read",
  Edit: "edit", MultiEdit: "edit", Write: "edit", NotebookEdit: "edit", apply_patch: "edit",
  Grep: "search", Glob: "search", WebSearch: "search", WebFetch: "search", ToolSearch: "search", web_search: "search",
};

const OUTPUT_MAX = 20_000;
const FAILED = new Set(["failed", "error", "timed_out", "timeout", "denied", "rejected"]);

const clip = (text: string): string => (text.length > OUTPUT_MAX ? `${text.slice(0, OUTPUT_MAX)}…` : text);
const firstLine = (text: string): string => text.trim().split("\n", 1)[0].slice(0, 300);

/** A call's input as a person reads it: the command alone, an edit as its old and new lines, anything else as sent. */
function inputText(name: string, input: Record<string, unknown>): string {
  const str = (key: string) => (typeof input[key] === "string" ? input[key] : undefined);
  const command = str("command") ?? str("cmd");
  if (command !== undefined) return command;
  const patch = str("patch") ?? (name === "apply_patch" ? str("input") : undefined);
  if (patch !== undefined) return patch;
  const lines = (text: string, mark: string) => text.split("\n").map((line) => mark + line).join("\n");
  const old = str("old_string");
  const next = str("new_string");
  if (old !== undefined || next !== undefined) return [old && lines(old, "- "), next && lines(next, "+ ")].filter(Boolean).join("\n");
  const content = str("content");
  if (content !== undefined) return content;
  return Object.keys(input).length ? JSON.stringify(input, null, 2) : "";
}

/** The steps in order. A result joins its call; one whose call is on an earlier page stands alone until that is read. */
export function stepsOf(items: readonly Item[]): Step[] {
  const steps: Step[] = [];
  const calls = new Map<string, Step>();
  for (const item of items) {
    if (item.withdrawn) continue;
    const text = item.text?.trim() ?? "";
    switch (item.kind) {
      case "tool_use": {
        const call = readPersonaToolCall(item);
        const name = canonicalTool(call.name ?? item.tool_name ?? "");
        const step: Step = { id: item.id, kind: KINDS[name] ?? "tool", at: item.ts, tool: humanizeTool(name), title: firstLine(toolChip(item)), input: clip(inputText(name, call.input ?? {})), open: true };
        steps.push(step);
        if (item.tool_use_id) calls.set(item.tool_use_id, step);
        break;
      }
      case "tool_result": {
        const call = item.tool_use_id ? calls.get(item.tool_use_id) : undefined;
        const step = call ?? { id: item.id, kind: "tool" as const, at: item.ts, title: firstLine(text) };
        const exit = item.outcome?.exit_code;
        const failed = item.is_error || (exit !== undefined && exit !== 0) || FAILED.has(item.outcome?.status ?? "");
        Object.assign(step, { output: clip(text), open: false, ...(failed && { failed }), ...(exit !== undefined && { exit }), ...(item.full_size && { cut: true }) });
        if (!call) steps.push(step);
        break;
      }
      case "text":
      case "recap":
        if (text) steps.push({ id: item.id, kind: item.role === "user" ? "prompt" : item.role === "assistant" ? "reply" : "notice", at: item.ts, title: firstLine(text), output: clip(text) });
        break;
      case "thinking":
        if (text) steps.push({ id: item.id, kind: "thought", at: item.ts, title: firstLine(text), output: clip(text) });
        break;
      case "notice":
        if (text) steps.push({ id: item.id, kind: "notice", at: item.ts, title: firstLine(text), output: clip(text) });
        break;
      default: // pictures and folds have no step of their own
    }
  }
  return steps;
}

export const shownSteps = (steps: readonly Step[], filter: StepFilter): Step[] => {
  const kinds: readonly StepKind[] | undefined = STEP_FILTERS[filter];
  return steps.filter((s) => (filter === "failed" ? s.failed : !kinds || kinds.includes(s.kind)));
};

/** Puts an older page before the held items. Pages may overlap where a turn was cut. */
export function withOlder(older: readonly Item[], held: readonly Item[]): Item[] {
  const have = new Set(held.map((i) => i.id));
  return [...older.filter((i) => !have.has(i.id)), ...held];
}
