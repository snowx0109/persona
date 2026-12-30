// The one line under the loft, and all there is of the theater in a narrow chat.
import { t } from "../../i18n";
import { Icon } from "../../ui/icons";

export function Summary({ working, waiting, queued, menu, onDetails, onDecide }: {
  working: number;
  waiting: number;
  queued: number;
  /** Whether the list of what waits is open; undefined when a click goes straight to the one thing there is. */
  menu: boolean | undefined;
  onDetails: () => void;
  onDecide: (anchor: HTMLElement) => void;
}) {
  const count = (what: "working" | "queue", count: number) => (
    <button key={what} type="button" data-sum={what} aria-haspopup="dialog" onClick={onDetails}>{t(`xiumi-theater.sum_${what}`, { count })}</button>
  );
  const parts = [
    working > 0 && count("working", working),
    waiting > 0 && (
      <button key="waiting" type="button" data-sum="waiting" {...(menu !== undefined && { "aria-haspopup": "menu", "aria-expanded": menu } as const)}
        onClick={(e) => onDecide(e.currentTarget)}>
        {t("xiumi-theater.sum_waiting", { count: waiting })}<Icon name="chevron-right" size={11} />
      </button>
    ),
    queued > 0 && count("queue", queued),
  ].filter(Boolean);
  return (
    <div className="xth-line" data-busy={working > 0 || undefined}>
      <i aria-hidden />
      {parts.length ? parts : <button type="button" data-sum="quiet" aria-haspopup="dialog" onClick={onDetails}>{t("xiumi-theater.quiet")}</button>}
    </div>
  );
}
