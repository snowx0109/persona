// The tags chosen in the sidebar and still on their way to the hub. They belong to the chat, not to the dialog: closed
// and opened again, it goes on from the newest set. The hub takes a chat's whole set, so a chat has one write on its way
// at a time and the next sends the newest set: two at once could bring an older set back.
import { t } from "../../i18n";
import { api, credentialOwner, enc, errorText, getToken } from "../../lib/api";
import { sameTags } from "../../lib/conversation-groups";
import { groupScope, scopeCurrent, type GroupWriteScope } from "../../lib/conversation-groups-scope";
import { MANAGER_HEADER, sameManager, shownManager } from "../../lib/manager-choice";
import { getState, refreshAssistant, subscribe } from "../../lib/store";
import { toast } from "../../ui/atoms";
import { savableTags } from "./groups";

interface TagEdit {
  readonly key: string;
  readonly id: string;
  /** The login and assistant the newest set was chosen under. */
  scope: GroupWriteScope;
  /** The set being saved. */
  shown: string[] | null;
  /** Chosen, and in no request yet. */
  waiting: string[] | null;
  /** The newest set the hub took, until the hub lists it: what a later refusal goes back to and a later choice starts from. */
  confirmed: string[] | null;
  /** The sets the hub listed or took before `confirmed`. A list with one of them was read too early to count. */
  before: string[][];
  /** Stops following the hub's list for `confirmed`. */
  unfollow?: () => void;
  /** The writes under way, their reads included. */
  running: Promise<void> | null;
  error: string;
}

const edits = new Map<string, TagEdit>();
const editors = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
const publish = () => {
  version++;
  for (const listener of listeners) listener();
};
export const tagEditsVersion = () => version;

/** A chat's own edits: the same id under another login or assistant is another chat. */
export const tagEditKey = (id: string) => JSON.stringify([credentialOwner(), shownManager(), id]);

/** An open editor says a refusal itself; without one, a toast does. */
export function watchTagEdits(key: string, listener: () => void): () => void {
  listeners.add(listener);
  editors.set(key, (editors.get(key) ?? 0) + 1);
  return () => {
    listeners.delete(listener);
    const left = editors.get(key)! - 1;
    if (left) return void editors.set(key, left);
    editors.delete(key);
    const edit = edits.get(key);
    if (edit) edit.error = "";
    forget(edit);
  };
}

/** The chat's tags as chosen here (undefined: as the hub lists them), and why the newest choice was refused. */
export const tagEdit = (key: string): { tags?: string[]; error: string } => {
  const edit = edits.get(key);
  return { tags: edit?.shown ?? edit?.confirmed ?? undefined, error: edit?.error ?? "" };
};

export function changeTags(key: string, id: string, tags: string[]) {
  let edit = edits.get(key);
  if (!edit) {
    edit = { key, id, scope: groupScope(), shown: null, waiting: null, confirmed: null, before: [], running: null, error: "" };
    edits.set(key, edit);
  }
  edit.scope = groupScope();
  // noted now: by the time the hub answers, another assistant's list can be the one shown
  edit.before.push(...[listedTags(edit)].filter((set) => set !== undefined));
  edit.shown = edit.waiting = tags;
  edit.error = "";
  edit.running ??= send(edit);
  publish();
}

/** Settles once nothing chosen for the chat is on its way. */
export const tagEditsDone = (key: string): Promise<void> => edits.get(key)?.running ?? Promise.resolve();

function forget(edit: TagEdit | undefined) {
  if (edit && !edit.running && !edit.confirmed && !edit.error && edits.get(edit.key) === edit) edits.delete(edit.key);
}

const signedIn = ({ scope }: TagEdit) => scope.owner === credentialOwner() && scope.token === getToken();
const onScreen = ({ scope }: TagEdit) => scope.manager === shownManager();

/** The chat's tags as the hub lists them; undefined while its assistant's list is not the one shown. */
function listedTags(edit: TagEdit): string[] | undefined {
  const assistant = getState().assistant;
  if (!onScreen(edit) || !sameManager(assistant?.manager, edit.scope.manager)) return;
  const chat = assistant?.conversations?.find((c) => c.session_id === edit.id);
  return chat && (chat.tags ?? []);
}

/** The hub took `tags`: they stand in for what it lists until it lists them, or a set newer than they are. */
function confirm(edit: TagEdit, tags: string[]) {
  edit.before.push(...[edit.confirmed, listedTags(edit)].filter((set) => set != null));
  edit.confirmed = tags;
  edit.unfollow ??= subscribe(() => followList(edit));
}

function settle(edit: TagEdit) {
  edit.unfollow?.();
  edit.unfollow = undefined;
  edit.confirmed = null;
  edit.before = [];
}

function followList(edit: TagEdit) {
  if (signedIn(edit)) {
    const listed = listedTags(edit);
    const early = (set: string[]) => !sameTags(set, edit.confirmed!) && edit.before.some((old) => sameTags(old, set));
    if (!listed || early(listed)) return;
  }
  settle(edit);
  forget(edit);
  publish();
}

async function send(edit: TagEdit): Promise<void> {
  let refused = "";
  let read = false;
  do {
    const chosen = edit.waiting;
    edit.waiting = null;
    if (chosen && !scopeCurrent(edit.scope)) {
      // the groups of an assistant no longer shown are not known, and one of them can have taken a tag's name since
      refused = t("xiumi-sidebar.not_sent");
    } else if (chosen) {
      // a group can have been made since the choice
      const tags = savableTags(chosen, getState().assistant, edit.id);
      try {
        await api(`/assistant/conversations/${enc(edit.id)}/tags`, {
          method: "PUT", json: { tags }, token: edit.scope.token, tokenOwner: edit.scope.owner, isAuthContextCurrent: () => signedIn(edit),
          ...(edit.scope.manager && { headers: { [MANAGER_HEADER]: edit.scope.manager } }),
        });
        confirm(edit, tags);
        const group = chosen.find((tag) => !tags.includes(tag));
        refused = group ? t("xiumi-sidebar.tag_is_group", { tag: group }) : "";
      } catch (e) {
        refused = t("xiumi-sidebar.save_failed", { error: errorText(e) });
      }
    }
    if (!signedIn(edit)) break;
    // a set chosen meanwhile is newer than the one just answered, refused or not
    if (edit.waiting) continue;
    // the sidebar's rows, and so their groups, follow what the hub lists
    read = onScreen(edit) && await refreshAssistant().catch(() => false);
  } while (edit.waiting);
  edit.running = null;
  edit.shown = null;
  if (read || !signedIn(edit) || !edit.confirmed) settle(edit);
  if (refused && signedIn(edit)) {
    if (editors.has(edit.key)) edit.error = refused;
    else toast(refused, "error");
  }
  forget(edit);
  publish();
}
