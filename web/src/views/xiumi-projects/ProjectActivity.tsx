import { useEffect, useMemo, useRef, useState } from "react";
import { readTaskDetail, readTaskTimeline } from "../../features/tasks/api";
import { formatDate, t } from "../../i18n";
import { ago } from "../../lib/format";
import { stateName } from "../../lib/state-labels";
import { Button, Loading } from "../../ui/atoms";
import { eventsOf, merged, type ActivityEvent } from "./activity";
import type { Row } from "./model";
import { TaskTitle } from "./parts";
import { dayOf } from "./schedule";
import { useView } from "./view";

/** Tasks read at a time; each is two small reads. */
const PAGE = 15;
const AT_ONCE = 4;

export function ProjectActivity({ rows }: { rows: readonly Row[] }) {
  const { machineName } = useView();
  const [pages, setPages] = useState(1);
  const [, drawn] = useState(0);
  const [reading, setReading] = useState(false);
  const kept = useRef(new Map<string, { version: string; events: ActivityEvent[]; whole: boolean }>());
  const [retry, setRetry] = useState(0);
  const newest = useMemo(() => rows.map((r) => r.task).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)), [rows]);
  const wanted = newest.slice(0, pages * PAGE);
  const key = wanted.map((task) => `${task.id}@${task.updated_at}`).join("\n");

  useEffect(() => {
    const stop = new AbortController();
    const queue = wanted.filter((task) => {
      const at = kept.current.get(task.id);
      return at?.version !== task.updated_at || !at.whole;
    });
    const worker = async () => {
      for (let task = queue.shift(); task && !stop.signal.aborted; task = queue.shift()) {
        const ask = { manager: task.manager, signal: stop.signal };
        const [timeline, details] = await Promise.allSettled([readTaskTimeline(task.id, ask), readTaskDetail(task.id, ask)]);
        if (stop.signal.aborted) return;
        kept.current.set(task.id, {
          version: task.updated_at,
          whole: timeline.status === "fulfilled" && details.status === "fulfilled",
          events: eventsOf(task, timeline.status === "fulfilled" ? timeline.value : undefined, details.status === "fulfilled" ? details.value : undefined),
        });
        drawn((n) => n + 1);
      }
    };
    setReading(queue.length > 0);
    void Promise.all(Array.from({ length: AT_ONCE }, worker)).then(() => {
      if (!stop.signal.aborted) setReading(false);
    });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names every task and version in `wanted`
  }, [key, retry]);

  const read = wanted.flatMap((task) => kept.current.get(task.id) ?? []);
  const events = merged(read.flatMap((r) => r.events), newest[wanted.length]?.updated_at);
  const failed = !reading && read.some((r) => !r.whole);

  if (!rows.length) return <p className="xp-empty">{t("xiumi-projects.no_tasks")}</p>;
  if (reading && read.length < wanted.length) return <Loading />;
  let day = "";
  return (
    <div className="xp-scroll">
      {failed && (
        <div role="alert" className="xp-notice">
          <span>{t("xiumi-projects.activity_partial")}</span>
          <Button icon="retry" onClick={() => setRetry((n) => n + 1)}>{t("xiumi-projects.retry")}</Button>
        </div>
      )}
      <ol className="xp-activity">
        {events.map((e) => {
          const on = dayOf(e.at) ?? "";
          const heading = on !== day;
          day = on;
          return (
            <li key={e.key}>
              {heading && <h2>{formatDate(new Date(e.at), { dateStyle: "medium" })}</h2>}
              <div className="xp-event" data-kind={e.kind}>
                <span className="xp-event-kind">{e.kind === "needs_you" ? stateName("needs_you") : t(`xiumi-projects.event_${e.kind}`)}</span>
                <TaskTitle task={e.task} />
                {e.machine && <span className="xp-tag">{machineName(e.machine)}</span>}
                <time dateTime={e.at} className="xp-muted">{ago(e.at)}</time>
                {e.note && <p className="xp-muted">{e.note}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      {newest.length > wanted.length && <button type="button" className="xp-more" disabled={reading} onClick={() => setPages(pages + 1)}>{t("xiumi-projects.older")}</button>}
    </div>
  );
}
