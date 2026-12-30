import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { navigate } from "../../lib/router";
import { workDuration } from "../../lib/work-groups";
import type { Item } from "../../lib/types";
import { Button, cx, Loading } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { readItems, type Run } from "./delivery";
import { clock, reasonText } from "./words";
import { shownSteps, STEP_FILTERS, stepsOf, withOlder, type Step, type StepFilter, type StepKind } from "./replay";
import { useView } from "./view";

const RUN_STATES = ["working", "needs_you", "idle", "unread", "offline"] as const;
const ICONS: Record<StepKind, string> = { command: "terminal", read: "file-text", edit: "pencil", search: "search", tool: "wrench", prompt: "user", reply: "chat", thought: "lightbulb", notice: "info" };

export const runName = (run: Pick<Run, "n" | "role">): string => t(run.role === "review" ? "xiumi-projects.delivery_run_review" : "xiumi-projects.delivery_run", { n: run.n });

export function RunsTab({ total, runs }: { total: number; runs: Run[] }) {
  const view = useView();
  const newest = useMemo(() => [...runs].reverse(), [runs]);
  const [open, setOpen] = useState<string | undefined>();
  if (!runs.length) return <p className="xp-empty">{t("xiumi-projects.delivery_no_runs")}</p>;
  return (
    <div className="xd-sections">
      {total > runs.length && <p className="xp-muted">{t("xiumi-projects.delivery_runs_older", { shown: runs.length, total })}</p>}
      <ul className="xd-runs">
        {newest.map((run) => {
          const key = `${run.machine_id}/${run.session_id || run.n}`;
          const state = RUN_STATES.find((s) => s === run.state);
          const shown = open === key;
          return (
            <li key={key} className="xd-run">
              <button type="button" className="xd-run-head" aria-expanded={shown} disabled={!run.session_id} onClick={() => setOpen(shown ? undefined : key)}>
                <span className={cx("xp-chevron", shown && "xp-chevron-open")}><Icon name="chevron-right" size={14} /></span>
                <span className="xd-run-name">
                  <b>{runName(run)}</b> {run.title}
                </span>
                <span className="xp-tag">{state ? t(`xiumi-projects.delivery_run_${state}`) : reasonText(run.reason)}</span>
                {run.archived && <span className="xp-tag">{t("xiumi-projects.delivery_run_archived")}</span>}
              </button>
              <p className="xd-facts">
                <span>{[run.model || t("xiumi-projects.delivery_model_unknown"), run.effort].filter(Boolean).join(" · ")}</span>
                <span>{view.machineName(run.machine_id)}</span>
                {run.started_at && <span>{t("xiumi-projects.delivery_from", { time: clock(run.started_at) })}</span>}
                {run.ended_at && <span>{t("xiumi-projects.delivery_until", { time: clock(run.ended_at) })}</span>}
                {run.duration_seconds !== undefined && <span>{t("xiumi-projects.delivery_elapsed", { time: workDuration(run.duration_seconds * 1000) })}</span>}
              </p>
              {run.start_error && <p className="xp-error">{run.start_error}</p>}
              {shown && <Replay run={run} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Replay({ run }: { run: Run }) {
  const [items, setItems] = useState<Item[]>();
  const [older, setOlder] = useState<number>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState<StepFilter>("all");
  const stop = useRef<AbortController>(undefined);

  const read = (before: number | undefined) => {
    const signal = stop.current!.signal;
    setBusy(true);
    setError(undefined);
    readItems(run, before, signal).then(
      (page) => {
        if (signal.aborted) return;
        const list = page.items ?? [];
        const next = list[0]?.seq ?? page.next_before_seq;
        setItems((held) => (before === undefined ? list : withOlder(list, held ?? [])));
        // an address that does not move back would ask for the same page for ever
        setOlder(page.has_more && next !== undefined && (before === undefined || next < before) ? next : undefined);
        setBusy(false);
      },
      (e: unknown) => {
        if (signal.aborted) return;
        setError(errorText(e));
        setBusy(false);
      },
    );
  };
  useEffect(() => {
    stop.current = new AbortController();
    read(undefined);
    return () => stop.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a run is read once when it is opened
  }, [run.machine_id, run.session_id]);

  const steps = useMemo(() => stepsOf(items ?? []), [items]);
  const shown = shownSteps(steps, filter);
  return (
    <div className="xd-replay">
      <div className="xd-replay-bar">
        <div role="group" aria-label={t("xiumi-projects.delivery_steps")} className="xd-filters">
          {(Object.keys(STEP_FILTERS) as StepFilter[]).map((f) => (
            <button key={f} type="button" aria-pressed={f === filter} onClick={() => setFilter(f)}>
              {t(`xiumi-projects.delivery_steps_${f}`)} <span>{shownSteps(steps, f).length}</span>
            </button>
          ))}
        </div>
        <Button icon="external-link" onClick={() => navigate({ name: "session", mid: run.machine_id, sid: run.session_id })}>{t("xiumi-projects.delivery_open_session")}</Button>
      </div>
      {error && (
        <div role="alert" className="xp-notice">
          <span>{error}</span>
          <Button icon="retry" onClick={() => read(items ? older : undefined)}>{t("xiumi-projects.retry")}</Button>
        </div>
      )}
      {older !== undefined && !error && <button type="button" className="xp-more" disabled={busy} onClick={() => read(older)}>{t("xiumi-projects.delivery_steps_older")}</button>}
      {busy && !items && <Loading />}
      {items && !shown.length && <p className="xp-empty">{t(steps.length ? "xiumi-projects.delivery_steps_none" : "xiumi-projects.delivery_steps_empty")}</p>}
      <ol className="xd-steps">{shown.map((step) => <StepRow key={step.id} step={step} />)}</ol>
    </div>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const words = !step.tool;
  return (
    <li className="xd-step" data-kind={step.kind} data-failed={step.failed || undefined}>
      <button type="button" className="xd-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={ICONS[step.kind]} size={14} />
        {step.tool && <b>{step.tool}</b>}
        <span className={cx("xd-step-title", step.tool && "xd-mono")}>{step.title}</span>
        {step.failed && <span className="xp-tag xd-checks-failing">{step.exit === undefined ? t("xiumi-projects.delivery_step_failed") : t("xiumi-projects.delivery_step_exit", { code: step.exit })}</span>}
        {step.open && <span className="xp-tag">{t("xiumi-projects.delivery_step_open")}</span>}
        {step.at && <time dateTime={step.at}>{clock(step.at)}</time>}
      </button>
      {open && (
        <div className="xd-step-body">
          {step.input && <pre>{step.input}</pre>}
          {step.output && <pre className={cx(words && "xd-words", step.failed && "xd-pre-failed")}>{step.output}</pre>}
          {!step.output && !step.open && <p className="xp-muted">{t("xiumi-projects.delivery_step_silent")}</p>}
          {step.cut && <p className="xp-muted">{t("xiumi-projects.delivery_step_cut")}</p>}
        </div>
      )}
    </li>
  );
}
