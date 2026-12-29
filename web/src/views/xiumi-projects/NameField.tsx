// A folder's or project's name edited in its row: Enter saves, Esc or leaving it cancels, an empty name is said.
import { useId, useState } from "react";
import { t } from "../../i18n";

export function NameField({ value, onCommit, onCancel }: { value: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(value);
  const [refused, setRefused] = useState(false);
  const hint = useId();
  const empty = refused && !text.trim();
  return (
    // a form's submit leaves the Enter that ends an input method's composition alone
    <form
      className="xp-rename"
      onSubmit={(e) => {
        e.preventDefault();
        const name = text.trim();
        if (!name) setRefused(true);
        else if (name === value.trim()) onCancel();
        else onCommit(name);
      }}
    >
      <input
        autoFocus
        value={text}
        aria-label={t("xiumi-projects.name")}
        aria-invalid={empty || undefined}
        aria-describedby={empty ? hint : undefined}
        className="h-7 w-full min-w-0 rounded-control bg-inset px-2 text-tree-row text-ink shadow-hairline outline-none pointer-coarse:h-9"
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={onCancel}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" && !e.nativeEvent.isComposing) onCancel();
        }}
      />
      {empty && <span id={hint} role="alert" className="px-0.5 text-submeta leading-snug text-red">{t("xiumi-projects.name_empty")}</span>}
    </form>
  );
}
