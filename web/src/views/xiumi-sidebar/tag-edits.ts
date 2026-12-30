// The tags chosen in the sidebar and still on their way to the hub. They belong to the chat, not to the dialog: closed
// and opened again, it goes on from the newest set. The hub takes a chat's whole set, so a chat has one write on its way
// at a time and the next sends the newest set: two at once could bring an older set back.
import { t } from "../../i18n";
import { api, credentialOwner, enc, errorText, getToken } from "../../lib/api";
import { sameTags } from "../../lib/conversation-groups";
import { MANAGER_HEADER, shownManager } from "../../lib/manager-choice";
import { getState, refreshAssistant, subscribe } from "../../lib/store";
import type { AssistantInfo } from "../../lib/types";
import { toast } from "../../ui/atoms";
import { savableTags } from "./groups";

interface TagEdit {
  readonly key: string;
  readonly id: string;
  readonly manager: string;
  readonly owner: string;
  readonly token: string;
  /** The assistant's profile when the newest set was chosen, for its groups once another assistant is shown. */
  assistant: AssistantInfo | null;
  /** What stands in for the hub's set; null: nothing does. */
  shown: string[] | null;
  /** Chosen, and in no request yet. */
  waiting: string[] | null;
  /** The newest set the hub took. */
  taken: string[] | null;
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
  return { tags: edit?.shown ?? undefined, error: edit?.error ?? "" };
};

export function changeTags(key: string, id: string, tags: string[]) {
  let edit = edits.get(key);
  if (!edit) {
    edit = { key, id, manager: shownManager(), owner: credentialOwner(), token: getToken(), assistant: null, shown: null, waiting: null, taken: null, running: null, error: "" };
    edits.set(key, edit);
  }
  edit.assistant = getState().assistant;
  edit.shown = edit.waiting = tags;
  edit.error = "";
  edit.running ??= send(edit);
  publish();
}

/** Settles once nothing chosen for the chat is on its way. */
export const tagEditsDone = (key: string): Promise<void> => edits.get(key)?.running ?? Promise.resolve();

function forget(edit: TagEdit | undefined) {
  if (edit && !edit.running && !edit.shown && !edit.error) edits.delete(edit.key);
}

const signedIn = (edit: TagEdit) => edit.owner === credentialOwner() && edit.token === getToken();
const onScreen = (edit: TagEdit) => edit.manager === shownManager();
const listedTags = (edit: TagEdit) => getState().assistant?.conversations?.find((c) => c.session_id === edit.id)?.tags ?? [];

/** A set that was saved but not read back is the newest known only until the hub lists another. */
function holdUntilListed(edit: TagEdit) {
  const [set, before] = [edit.shown, listedTags(edit)];
  const stop = subscribe(() => {
    if (edit.shown === set && sameTags(listedTags(edit), before)) return;
    stop();
    if (edit.shown !== set) return;
    edit.shown = null;
    forget(edit);
    publish();
  });
}

async function send(edit: TagEdit): Promise<void> {
  let refused = "";
  let read = false;
  do {
    const chosen = edit.waiting;
    if (chosen) {
      edit.waiting = null;
      // a group can have been made since the choice
      const tags = savableTags(chosen, onScreen(edit) ? getState().assistant : edit.assistant, edit.id);
      try {
        await api(`/assistant/conversations/${enc(edit.id)}/tags`, {
          method: "PUT", json: { tags }, token: edit.token, tokenOwner: edit.owner, isAuthContextCurrent: () => signedIn(edit),
          ...(edit.manager && { headers: { [MANAGER_HEADER]: edit.manager } }),
        });
        edit.taken = tags;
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
  const lost = !signedIn(edit) || !onScreen(edit);
  edit.shown = read || lost ? null : edit.taken;
  if (edit.shown && sameTags(edit.shown, listedTags(edit))) edit.shown = null;
  if (edit.shown) holdUntilListed(edit);
  edit.taken = null;
  if (refused && signedIn(edit)) {
    if (editors.has(edit.key)) edit.error = refused;
    else toast(refused, "error");
  }
  forget(edit);
  publish();
}
