// "Edit tags…" of a pinned chat's menu (../ConversationRowMenu.tsx loads it on the click): the tags in use as rows to
// tick, and a field for a new one. Every change is saved as it is made, so the groups behind the dialog follow it. A
// sidebar group's name is no choice here: the hub would unpin the chat and move it there (./groups.ts savableTags).
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n";
import { normalizeTags, TAG_MAX_LENGTH, TAGS_MAX } from "../../lib/conversation-list";
import { conversationTitle } from "../../lib/conversations";
import { composing } from "../../lib/send-history";
import { useStore } from "../../lib/store";
import type { Session } from "../../lib/types";
import { Button, cx, Dialog } from "../../ui/atoms";
import { CheckMark } from "../../ui/CheckMark";
import { inputClass } from "../assistant/parts";
import { orderTags, savableTags, sidebarGroupNames } from "./groups";
import { keepRowFocus } from "./row-focus";
import { changeTags, tagEdit, tagEditKey, tagEditsVersion, watchTagEdits } from "./tag-edits";

export function EditTagsDialog({ s, anchor, onClose }: { s: Session; anchor?: HTMLElement; onClose: () => void }) {
  const assistant = useStore((st) => st.assistant);
  const id = s.session_id;
  const [key] = useState(() => tagEditKey(id));
  useSyncExternalStore(useCallback((changed) => watchTagEdits(key, changed), [key]), tagEditsVersion);
  // a saved tag can move the row to another group, and with it goes the element the focus would return to
  useEffect(() => () => { if (anchor) keepRowFocus(id, key, anchor); }, [id, key, anchor]);
  const groups = sidebarGroupNames(assistant);
  const edit = tagEdit(key);
  const tags = (edit.tags ?? normalizeTags(s.tags ?? [])).filter((tag) => !groups.has(tag));
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState("");
  // A tag this chat was the last to carry keeps its row while the dialog is open, to tick again.
  const [had, setHad] = useState(tags);
  const chosen = assistant?.conversation_tag_filters;
  const known = orderTags([
    ...(chosen ?? []),
    ...(assistant?.conversations ?? []).flatMap((c) => c.tags ?? []),
    ...had,
    ...tags,
  ], chosen).filter((tag) => !groups.has(tag));
  const full = savableTags(tags, assistant, id).length >= TAGS_MAX;
  const error = invalid || edit.error;

  const save = (next: string[]) => {
    setInvalid("");
    setHad(normalizeTags([...had, ...next]));
    changeTags(key, id, next);
  };
  const add = () => {
    const tag = draft.trim();
    if (!tag) return;
    if (Array.from(tag).length > TAG_MAX_LENGTH) return setInvalid(t("assistant-history.tag_too_long", { max: TAG_MAX_LENGTH }));
    if (groups.has(tag)) return setInvalid(t("xiumi-sidebar.tag_is_group", { tag }));
    if (tags.includes(tag)) return setDraft("");
    if (full) return setInvalid(t("assistant-history.tag_count_limit", { max: TAGS_MAX }));
    setDraft("");
    save(normalizeTags([...tags, tag]));
  };

  return (
    <Dialog open onClose={onClose} title={t("assistant-history.tags_title")} width={360}>
      <p className="truncate text-submeta text-ink-3" title={conversationTitle(s)}>{conversationTitle(s)}</p>
      <form className="mt-2.5 flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input
          className={inputClass}
          value={draft}
          autoFocus
          onChange={(e) => { setDraft(e.target.value); setInvalid(""); }}
          onKeyDown={(e) => e.key === "Enter" && composing(e.nativeEvent) && e.preventDefault()}
          placeholder={t("assistant-history.tags_placeholder")}
          aria-label={t("assistant-history.tags_placeholder")}
        />
        <Button type="submit" tone="quiet" disabled={!draft.trim()}>{t("assistant-history.tags_add")}</Button>
      </form>
      {known.length > 0 && (
        <div role="group" aria-label={t("assistant-history.tags_title")} className="mt-2.5 max-h-60 overflow-y-auto">
          {known.map((tag) => {
            const on = tags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={!on && full}
                onClick={() => save(on ? tags.filter((each) => each !== tag) : [...tags, tag])}
                className="flex min-h-8 w-full items-center gap-2 rounded-control px-2 text-left text-meta text-ink hover:bg-hover disabled:opacity-50"
              >
                <CheckMark on={on} />
                <span className="min-w-0 truncate">{tag}</span>
              </button>
            );
          })}
        </div>
      )}
      <p role={error ? "alert" : undefined} className={cx("mt-2.5 text-submeta leading-relaxed", error ? "text-red" : "text-ink-3")}>
        {error || t("xiumi-sidebar.tags_hint")}
      </p>
    </Dialog>
  );
}
