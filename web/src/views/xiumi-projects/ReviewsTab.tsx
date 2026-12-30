import { useState } from "react";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { navigate } from "../../lib/router";
import { Button, toast } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { MarkdownOnDemand } from "../../ui/MarkdownOnDemand";
import { addNote, type ReviewEvent, type Reviews } from "./delivery";
import { useView } from "./view";
import { clock } from "./words";

const LIFECYCLE = ["created", "started", "delivered", "closed", "cancelled", "reopened"] as const;
const VERDICTS = ["accepted", "rework", "needs_user", "parked", "cancelled"] as const;
const PEOPLE = ["owner", "supervisor", "reviewer", "agent", "judge"] as const;
const CHECKED = ["done", "not_done", "waiting", "needs_user", "undelivered"] as const;
const NOTE_MAX = 10_000;

function eventName(e: ReviewEvent): string {
  switch (e.kind) {
    case "lifecycle": {
      const kind = LIFECYCLE.find((k) => k === e.verdict);
      return kind ? t(`xiumi-projects.event_${kind}`) : (e.verdict ?? "");
    }
    case "review": {
      const verdict = VERDICTS.find((v) => v === e.verdict);
      return verdict ? t(`xiumi-projects.event_review_${verdict}`) : t("xiumi-projects.delivery_event_review");
    }
    case "check": {
      const verdict = CHECKED.find((v) => v === e.verdict);
      return t(`xiumi-projects.delivery_check_${verdict ?? "unsure"}`);
    }
    case "auto_review":
    case "finding":
    case "decision":
    case "ask":
    case "report":
    case "answer":
    case "note":
      return t(`xiumi-projects.delivery_event_${e.kind}`);
  }
}

export function ReviewsTab({ id, manager, reviews, onAdded }: { id: string; manager?: string; reviews: Reviews; onAdded: () => void }) {
  const view = useView();
  return (
    <div className="xd-sections">
      {reviews.round > 0 && <p className="xp-muted">{t("xiumi-projects.delivery_rounds", { count: reviews.round })}</p>}
      {reviews.partial && <p role="status" className="xd-warn">{t("xiumi-projects.delivery_reviews_partial")}</p>}
      {reviews.events.length ? <ol className="xd-events">{reviews.events.map((e, i) => <Event key={i} event={e} />)}</ol> : <p className="xp-empty">{t("xiumi-projects.delivery_no_reviews")}</p>}
      {!view.readOnly && <NoteForm id={id} manager={manager} onAdded={onAdded} />}
    </div>
  );
}

function Event({ event: e }: { event: ReviewEvent }) {
  const by = PEOPLE.find((p) => p === e.by);
  const unmet = e.checks?.filter((c) => !c.met) ?? [];
  return (
    <li className="xd-event" data-kind={e.kind} data-verdict={e.verdict}>
      <div className="xd-event-head">
        <b>{eventName(e)}</b>
        {by && <span>{t(`xiumi-projects.delivery_by_${by}`)}</span>}
        {Boolean(e.round) && <span className="xp-tag">{t("xiumi-projects.delivery_round", { n: e.round ?? 0 })}</span>}
        {e.kind === "auto_review" && <span className="xp-tag">{t("xiumi-projects.delivery_findings", { count: e.count ?? 0, blocking: e.blocking ?? 0 })}</span>}
        {e.replaced && <span className="xp-tag">{t("xiumi-projects.delivery_replaced")}</span>}
        {e.at && <time dateTime={e.at}>{clock(e.at)}</time>}
      </div>
      {e.title && <p className="xd-event-title">{e.title}</p>}
      {e.text && <MarkdownOnDemand text={e.text} small />}
      {unmet.length > 0 && <ul className="xd-unmet">{unmet.map((c, i) => <li key={i}><Icon name="x" size={12} /><span>{c.criterion}{c.evidence && <span className="xp-muted"> {c.evidence}</span>}</span></li>)}</ul>}
      {e.detail && (
        <details className="xp-goal">
          <summary>{t("xiumi-projects.delivery_more")}</summary>
          <p>{e.detail}</p>
        </details>
      )}
      {e.machine_id && e.session_id && (
        <button type="button" className="xd-link" onClick={() => navigate({ name: "session", mid: e.machine_id!, sid: e.session_id! })}>{t("xiumi-projects.delivery_open_session")}</button>
      )}
    </li>
  );
}

function NoteForm({ id, manager, onAdded }: { id: string; manager?: string; onAdded: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    addNote(id, manager, text)
      .then(
        () => {
          setText("");
          toast(t("xiumi-projects.delivery_note_added"), "ok");
          onAdded();
        },
        (e: unknown) => toast(errorText(e), "error"),
      )
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="xd-note"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label>
        <span>{t("xiumi-projects.delivery_note")}</span>
        <textarea rows={3} maxLength={NOTE_MAX} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="xd-note-foot">
        <p className="xp-muted">{t("xiumi-projects.delivery_note_hint")}</p>
        <Button type="submit" icon="send" busy={busy} disabled={!text.trim()}>{t("xiumi-projects.delivery_note_add")}</Button>
      </div>
    </form>
  );
}
