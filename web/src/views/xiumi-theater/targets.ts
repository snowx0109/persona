// Where a click on something that waits for the user goes. A card this chat holds is shown over its own composer, by the
// address's card (lib/card-focus.ts), as a link from anywhere else in the app shows it; one another chat holds opens there.
import { t } from "../../i18n";
import { stripBase } from "../../lib/base";
import { cardState, focusedCardKey } from "../../lib/card-focus";
import { requestHome, requestHomeMachine } from "../../lib/child-sessions";
import { conversationPage, conversationRoute } from "../../lib/conversation-page";
import { decisionKey, taskDecisionCards } from "../../lib/decision-pager";
import { requestDirectWaiting } from "../../lib/direct-waiting";
import { getFeedState } from "../../lib/feed";
import { openAgent, openTask } from "../../lib/handoff";
import { sameManager, shownManager } from "../../lib/manager-choice";
import { requestRoute } from "../../lib/request-route";
import { navigate } from "../../lib/router";
import { isSide, sideFoldOn } from "../../lib/side-fold";
import { showSide } from "../../lib/side-panel";
import { getSession, getState, taskSessionLookup } from "../../lib/store";
import type { Interaction, Session } from "../../lib/types";
import { toast } from "../../ui/atoms";
import type { Target } from "./types";

/** The chat a click came from: its address, the cards it stacks over its composer, the theater's own box, which stands in the
 *  same page as that composer, how to fold that box when a card has no room under it (settles once folded), and whether the
 *  click is still the latest thing asked of the theater. */
export interface Here {
  mid: string;
  sid: string;
  asks: readonly Interaction[];
  box: HTMLElement | null;
  makeRoom: (ask: Interaction) => Promise<void>;
  current: () => boolean;
}

/** What came of bringing a card up: `dropped` when the user went on to something else or the card was dealt with meanwhile,
 *  so that nothing more is to be done; `missing` when it still waits and this chat cannot show it. */
type Shown = "shown" | "missing" | "dropped";

const LOOKS = 12;
const UNFOLD_AT = 4;
const LOOK_MS = 50;
const READABLE = 200;
const HIDDEN = "[hidden],[inert],[aria-hidden=true],[data-chat-cards].hidden";

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** This chat's own composer, in the workspace that stands beside the box: another chat open next to it has one too. */
const dockOf = ({ box }: Here) => box?.parentElement?.querySelector<HTMLElement>(":scope > * > [data-chat-pane] [data-chat-dock]") ?? undefined;
/** Whether it can be seen: a fold (ui/atoms.tsx Collapse) keeps what it hides, with its row at 0fr before it turns inert. */
function drawn(el: HTMLElement | null | undefined): boolean {
  if (!el || el.closest(HIDDEN)) return false;
  for (let at: HTMLElement | null = el; at; at = at.parentElement) if (at.style.gridTemplateRows === "0fr") return false;
  return true;
}

export const sameCard = (a: Interaction, b: Interaction) => a.id === b.id && sameManager(a.manager, b.manager);
/** Whether the card is the chat's own or a folded child's. */
export const atHome = (ask: Interaction, { mid, sid }: Pick<Here, "mid" | "sid">) => requestHomeMachine(ask) === mid && requestHome(ask) === sid;
const waits = (ask: Interaction) => getState().interactions.some((ix) => sameCard(ix, ask));

/** Whether the boxes the card scrolls in leave too little of it to read: with two cards up, they shrink to a sliver. */
function squeezed(card: HTMLElement, dock: HTMLElement): boolean {
  for (let el = card.parentElement; el && el !== dock; el = el.parentElement) {
    if (el.matches("[data-scroll-box]") && el.clientHeight < Math.min(el.scrollHeight, READABLE)) return true;
  }
  return false;
}

/** The place of a focused card among all the page was sent to. */
const focusSeq = (state?: unknown) => Number(focusedCardKey(state)?.split("\0")[1] ?? 0);

/** Watches for the user going on to something else than the card just asked for, in the chat's own controls or by an address
 *  with another card. The click that asked is over by now, but for the repeats of a key still held. */
function watchUser(asked: Record<string, unknown>) {
  const seq = focusSeq(asked);
  let acted = false;
  const act = (event: Event) => { if (!(event instanceof KeyboardEvent && event.repeat)) acted = true; };
  document.addEventListener("pointerdown", act, true);
  document.addEventListener("keydown", act, true);
  return {
    // a menu that closes can bring back an older entry with an older card: only a newer one is the user's
    movedOn: () => acted || focusSeq() > seq,
    stop: () => {
      document.removeEventListener("pointerdown", act, true);
      document.removeEventListener("keydown", act, true);
    },
  };
}

/** Brings the card up over this chat's composer. The user can answer it, click on or leave at any wait in here, so each is
 *  followed by a look at whether it is still wanted. */
async function showHere(ask: Interaction, here: Here): Promise<Shown> {
  const dock = dockOf(here);
  if (!dock) return "missing";
  const asked = cardState(ask.id);
  navigate(stripBase(location.pathname) + location.search, false, asked);
  const page = location.pathname;
  const user = watchUser(asked);
  const wanted = () => here.current() && !user.movedOn() && dock.isConnected && location.pathname === page && waits(ask);
  try {
    const { revealPendingCard } = await import("../chat/Interactions");
    for (let look = 0; look < LOOKS; look++) {
      if (!wanted()) return "dropped";
      const up = [...dock.querySelectorAll<HTMLElement>("[data-card]")].find((card) => card.dataset.card === ask.id && drawn(card));
      // the pager turns to it a render later: scrolling before that finds nothing, and a folded stack opens only when asked
      if (up || look === UNFOLD_AT) revealPendingCard(dock, ask.id, false);
      if (up) {
        if (!squeezed(up, dock)) return "shown";
        await here.makeRoom(ask);
        if (!wanted()) return "dropped";
        revealPendingCard(dock, ask.id, false);
        return "shown";
      }
      await wait(LOOK_MS);
    }
    return wanted() ? "missing" : "dropped";
  } finally {
    user.stop();
  }
}

/** Whether this chat draws the card over its composer: its own, a folded child's, or one of its tasks' in the decision
 *  pager (ChatView's allTaskDecisions), whose Agent has a chat of its own. */
function holds(ask: Interaction, here: Here): boolean {
  if (atHome(ask, here)) return true;
  const { mid, sid, asks } = here;
  const key = decisionKey(ask);
  if (asks.some((ix) => decisionKey(ix) === key)) return true;
  const state = getState();
  const feed = getFeedState();
  return taskDecisionCards({
    conversation: sid, conversationMachine: mid, main: state.assistant?.main, manager: shownManager(), todos: state.todos,
    interactions: state.interactions, lookup: taskSessionLookup(state), feed: feed.feeds[sid] ?? [], plans: feed.plans, cards: feed.taskCards[sid],
  }).some(({ interaction }) => decisionKey(interaction) === key);
}

function openSession(session: Session) {
  if (!session.assistant) return openAgent(session.machine_id, session.session_id);
  const nameMachine = session.machine_id !== getState().assistant?.machine_id;
  navigate(conversationPage(session.session_id, session.machine_id, session.manager, undefined, nameMachine));
}

async function openAsk(ask: Interaction, here: Here) {
  const state = getState();
  if (!waits(ask)) return toast(t("xiumi-theater.gone"));
  const to = requestRoute(ask);
  if (to.name !== "session") return navigate(to);
  const side = isSide(ask) ? ask.session_id : sideFoldOn() ? ask.folded_side : undefined;
  if (holds(ask, here)) {
    if (await showHere(ask, here) !== "missing") return;
    // not over the composer: it is in the chat of the session that asks
    if (side) return showSide(here.mid, here.sid, side);
    if (ask.machine_id === here.mid && ask.session_id === here.sid) return toast(t("xiumi-theater.unreachable"));
    return openAgent(ask.machine_id, ask.session_id);
  }
  const row = getSession(to.mid, to.sid);
  if (row?.deleted) return toast(t("xiumi-theater.gone"));
  const page = conversationRoute(to.mid, to.sid, state.sessions, state.assistant, row);
  // a side's and a worker's address is its parent's page with it beside the chat (App.tsx)
  if (page.name === "session" && !side && ask.folded_as !== "worker") return openAgent(to.mid, to.sid);
  navigate(page.name === "session" ? to : page, false, cardState(ask.id));
}

function openTray(target: Extract<Target, { kind: "tray" }>, here: Here) {
  // an owner who took the tray away, a call and a chat that only reads have no list to open
  if (drawn(dockOf(here)?.querySelector<HTMLElement>('[data-tray-entry="needs"]'))) return requestDirectWaiting(here.sid);
  if (target.conversation && target.conversation !== here.sid) return navigate(conversationPage(target.conversation, undefined, target.manager));
  toast(t("xiumi-theater.unreachable"));
}

function open(target: Target, here: Here) {
  switch (target.kind) {
    case "session":
      return getSession(target.session.machine_id, target.session.session_id)?.deleted ? toast(t("xiumi-theater.gone")) : openSession(target.session);
    case "todo":
      return getState().todos.some((todo) => todo.id === target.id && sameManager(todo.manager, target.manager))
        ? openTask(target.id, target.manager) : toast(t("xiumi-theater.gone"));
    case "ask":
      return openAsk(target.ask, here);
    case "tray":
      return openTray(target, here);
  }
}

export async function openTarget(target: Target, here: Here): Promise<void> {
  try {
    await open(target, here);
  } catch {
    if (here.current()) toast(t("xiumi-theater.unreachable"));
  }
}
