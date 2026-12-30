import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { api, enc, errorText } from "../../lib/api";
import { sameTags } from "../../lib/conversation-groups";
import { normalizeTags } from "../../lib/conversation-list";
import { refreshAssistant } from "../../lib/store";
import type { Session } from "../../lib/types";
import { toast } from "../../ui/atoms";

/**
 * A chat's tags, saved with every change. The hub takes the whole set, so one write is on its way at a time and the next
 * sends the newest set: a slower answer cannot bring an older set back. A refusal puts the hub's set back and says why,
 * in a toast once the editor is gone. Writes under way outlive the editor.
 */
export function useTagEdits(s: Session): { tags: string[]; error: string; change: (tags: string[]) => void } {
  const [wanted, setWanted] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const next = useRef<string[] | null>(null);
  const saving = useRef(false);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const save = async () => {
    saving.current = true;
    let failure: unknown;
    let read = true;
    do {
      const tags = next.current!;
      next.current = null;
      try {
        await api(`/assistant/conversations/${enc(s.session_id)}/tags`, { method: "PUT", json: { tags } });
      } catch (e) {
        failure = e;
        next.current = null;
      }
      // the sidebar's rows, and so their groups, follow what the hub lists
      if (!next.current) read = await refreshAssistant().then(() => true, () => false);
    } while (next.current);
    saving.current = false;
    if (failure === undefined && !read) return; // saved, but not read back: the set chosen here is still the newest known
    setWanted(null);
    if (failure === undefined) return;
    const message = t("xiumi-sidebar.save_failed", { error: errorText(failure) });
    if (open.current) setError(message);
    else toast(message, "error");
  };

  const tags = wanted ?? normalizeTags(s.tags ?? []);
  return {
    tags,
    error,
    change: (chosen) => {
      if (sameTags(chosen, tags)) return;
      setError("");
      setWanted(chosen);
      next.current = chosen;
      if (!saving.current) void save();
    },
  };
}
