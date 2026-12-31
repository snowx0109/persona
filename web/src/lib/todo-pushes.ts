// To-do pushes arrive in bursts. This loop loads on the first push, after the first screen: settle a short window,
// check the cheap hub-wide revision when one is available, and read the complete list only when it changed.
// While the list keeps changing (agents working on several to-dos), complete reads that pushes cause are at least
// TODO_PUSH_MIN_GAP apart: a hub pushing about once a second had one tab read the whole list (megabytes) 50–60
// times a minute. The first change after a quiet spell still reads after the short settle; the page's own changes
// never wait (store.ts refreshTodos).
// An unchanged revision that does not cover the whole list (personal items) still owes a complete read, but only
// TODO_PUSH_UNCHANGED_GAP after the last one; a read put off this way runs when the gap ends, without another push.
import type { api } from "./api";

type Hooks = [
  revision: () => string,
  refresh: () => Promise<void>,
  inFront: () => boolean,
  request: typeof api,
  refreshDetails: () => void,
  /**
   * Revision endpoint for the active backbone. The strict domain backbone uses `GET /tasks/revision`
   * (`X-Persona-Tasks-Revision`); an N-1 legacy hub keeps `GET /todos/revision`. Defaults to the canonical route.
   */
  revisionPath?: () => string,
  /**
   * Whether the revision validator covers the whole merged list. The legacy `/todos/revision` does; the strict
   * `/tasks/revision` covers only the Core snapshot, so a 304 there must still take the coarse merged refresh
   * (which re-reads the personal domain), at most once per TODO_PUSH_UNCHANGED_GAP. Defaults to true (legacy behavior).
   */
  revisionCoversWholeList?: () => boolean,
  /** Optional jittered backoff cooldown (ms) after recent timeout or transient list failures. */
  backoffMs?: () => number,
];

const TODO_PUSH_SETTLE = 200;
const TODO_PUSH_MIN_GAP = 2000;
const TODO_PUSH_UNCHANGED_GAP = 12_000;
let hooks: Hooks | undefined;
let lastPushedRead = -Infinity; // when a push last started a complete read
let lastPutOff = -Infinity; // when an unchanged revision last put one off
let pushedRead = false;
let pushedAgain = false;
let pushedHidden = false;
let pushedTimer: ReturnType<typeof setTimeout> | undefined;
let putOffTimer: ReturnType<typeof setTimeout> | undefined;
let pushedEpoch = 0;

function readAll(h: Hooks) {
  lastPushedRead = Date.now();
  clearTimeout(putOffTimer);
  putOffTimer = undefined;
  return h[1]();
}

async function refreshPushedTodos(epoch: number) {
  const h = hooks!;
  const revision = h[0]();
  if (!revision) {
    await readAll(h);
    return;
  }
  let status = 0;
  try {
    await h[3](h[5] ? h[5]() : "/tasks/revision", {
      headers: { "If-None-Match": revision },
      onResponse: (_headers, code) => { status = code; },
    });
    if (epoch !== pushedEpoch) return;
    // A Core 304 says nothing about personal items. The merged refresh below already invalidates
    // open details, so only notify them here when the list is skipped or its read put off.
    if (status === 304) {
      const wait = lastPushedRead + TODO_PUSH_UNCHANGED_GAP - Date.now();
      const whole = h[6]?.() !== false;
      if (!whole && wait > 0) {
        lastPutOff = Date.now();
        putOffTimer ??= setTimeout(() => {
          putOffTimer = undefined;
          run();
        }, wait);
      }
      if (whole || wait > 0) {
        h[4]();
        return;
      }
    }
  } catch {
    // A manager can become old or unavailable between hello and this request. The original full read is the fallback
    // for 404/409/503 and network failures alike, and remains responsible for the page's error state.
  }
  if (epoch !== pushedEpoch) return;
  if (!h[2]()) {
    pushedHidden = true;
    return;
  }
  await readAll(h);
}

function run() {
  const h = hooks!;
  if (!h[2]()) {
    pushedHidden = true;
    return;
  }
  pushedHidden = false;
  if (pushedRead) {
    pushedAgain = true;
    return;
  }
  if (pushedTimer !== undefined) return;
  const epoch = pushedEpoch;
  pushedTimer = setTimeout(() => {
    pushedTimer = undefined;
    if (epoch !== pushedEpoch) return;
    if (!h[2]()) {
      pushedHidden = true;
      return;
    }
    pushedRead = true;
    void refreshPushedTodos(epoch).finally(() => {
      if (epoch !== pushedEpoch) return;
      pushedRead = false;
      if (!pushedAgain && !pushedHidden) return;
      pushedAgain = false;
      pushedHidden = false;
      run();
    });
  }, Math.max(TODO_PUSH_SETTLE, Math.max(lastPushedRead, lastPutOff) + TODO_PUSH_MIN_GAP - Date.now(), h[7]?.() ?? 0));
}

export function push(h: Hooks) {
  hooks = h;
  run();
}

/** The login reset in store calls this synchronously once this lazy loop has loaded. */
export function reset() {
  pushedEpoch++;
  clearTimeout(pushedTimer);
  clearTimeout(putOffTimer);
  pushedTimer = putOffTimer = undefined;
  pushedRead = false;
  pushedAgain = false;
  pushedHidden = false;
  lastPushedRead = lastPutOff = -Infinity;
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (hooks && document.visibilityState === "visible" && pushedHidden) run();
  });
}
