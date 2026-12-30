import { useState } from "react";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { toast } from "../../ui/atoms";
import { addNote } from "./delivery";

export interface NoteDraft {
  text: string;
  busy: boolean;
  write: (text: string) => void;
  save: () => void;
}

/** The note being written for one task. The drawer holds it, so it outlives the tab it is written in; another task or
 *  manager starts with none, and a save that ends late only clears the note it saved. */
export function useNote(id: string, manager: string | undefined, onAdded: () => void): NoteDraft {
  const of = JSON.stringify([manager, id]);
  const [held, setHeld] = useState({ of, text: "", busy: false });
  const { text, busy } = held.of === of ? held : { text: "", busy: false };
  const save = () => {
    if (!text.trim() || busy) return;
    setHeld({ of, text, busy: true });
    const end = (left: string) => setHeld((now) => (now.of === of ? { of, text: left, busy: false } : now));
    addNote(id, manager, text).then(
      () => {
        end("");
        toast(t("xiumi-projects.delivery_note_added"), "ok");
        onAdded();
      },
      (e: unknown) => {
        end(text);
        toast(errorText(e), "error");
      },
    );
  };
  return { text, busy, write: (next) => setHeld({ of, text: next, busy: false }), save };
}
