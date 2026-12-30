import { t } from "../../i18n";
import { ago } from "../../lib/format";
import { MarkdownOnDemand } from "../../ui/MarkdownOnDemand";
import { Icon } from "../../ui/icons";
import { cx } from "../../ui/atoms";
import type { Criterion, Overview, PullRequest } from "./delivery";

const CRITERIA = { met: "circle-check", not_met: "x", dropped: "x" } as const;
const STATES = ["met", "not_met", "dropped"] as const;
const DELIVERIES = ["live", "pr", "merged", "off", "none"] as const;
const PR_STATES = ["open", "merged", "closed"] as const;
const CHECKS: Partial<Record<string, "passing" | "failing" | "pending">> = { success: "passing", passing: "passing", failure: "failing", failing: "failing", pending: "pending" };

/** A link only when it is a web address; a task's text may hold any scheme. */
export const webLink = (url: string | undefined): string | undefined => (url && /^https?:\/\//i.test(url) ? url : undefined);

export function Pull({ pr }: { pr: PullRequest }) {
  const state = PR_STATES.find((s) => s === pr.state);
  const checks = CHECKS[pr.checks ?? ""];
  const url = webLink(pr.url);
  return (
    <li className="xd-pull">
      <Icon name="git-pull-request" size={14} />
      {url ? <a href={url} target="_blank" rel="noreferrer">{pr.title || url.replace(/^https?:\/\//i, "")}</a> : <span>{pr.title || pr.url}</span>}
      {pr.draft && <span className="xp-tag">{t("xiumi-projects.delivery_pr_draft")}</span>}
      {state && <span className="xp-tag">{t(`xiumi-projects.delivery_pr_${state}`)}</span>}
      {checks && <span className={cx("xp-tag", `xd-checks-${checks}`)}>{t(`xiumi-projects.delivery_checks_${checks}`)}</span>}
    </li>
  );
}

function CriterionRow({ line }: { line: Criterion }) {
  const state = STATES.find((s) => s === line.state);
  return (
    <li className="xd-criterion" data-state={state ?? "unchecked"}>
      <Icon name={state ? CRITERIA[state] : "circle"} size={16} />
      <div>
        <p>
          {line.criterion} <span className="xp-tag">{t(`xiumi-projects.delivery_criterion_${state ?? "unchecked"}`)}</span>
        </p>
        {line.evidence && <p className="xd-evidence">{line.evidence}</p>}
        {line.artifacts?.map((a, i) => {
          const url = webLink(a.url);
          return url && <a key={i} href={url} target="_blank" rel="noreferrer">{a.label || url}</a>;
        })}
      </div>
    </li>
  );
}

export function DeliveryOverview({ overview: { task, description, criteria, blocks } }: { overview: Overview }) {
  const met = criteria.filter((c) => c.state === "met").length;
  const counted = criteria.filter((c) => c.state !== "dropped").length;
  // A task from an older hub has no such times, and ago() has no words for that.
  const [created, updated] = [ago(task.created_at), ago(task.updated_at)];
  const pulls = [task.pr_status, ...(task.other_prs ?? [])].filter((pr): pr is PullRequest => Boolean(pr?.url));
  if (!pulls.length && task.pr_url) pulls.push({ url: task.pr_url });
  const delivery = DELIVERIES.find((d) => d === task.delivery?.state);
  return (
    <div className="xd-sections">
      {task.start_error && <p role="alert" className="xd-warn">{task.start_error}</p>}
      <section>
        <h3>{t("xiumi-projects.goal")}</h3>
        {task.brief?.goal && <MarkdownOnDemand text={task.brief.goal} small />}
        {description ? (
          task.brief?.goal ? (
            <details className="xp-goal">
              <summary>{t("xiumi-projects.delivery_description")}</summary>
              <MarkdownOnDemand text={description} small />
            </details>
          ) : (
            <MarkdownOnDemand text={description} small />
          )
        ) : (
          !task.brief?.goal && <p className="xp-muted">{t("xiumi-projects.delivery_no_description")}</p>
        )}
      </section>
      <section>
        <h3>
          {t("xiumi-projects.delivery_criteria")}
          {counted > 0 && <span className="xp-muted">{t("xiumi-projects.delivery_criteria_met", { met, total: counted })}</span>}
        </h3>
        {criteria.length ? <ul className="xd-criteria">{criteria.map((line, i) => <CriterionRow key={i} line={line} />)}</ul> : <p className="xp-muted">{t("xiumi-projects.delivery_no_criteria")}</p>}
      </section>
      <section>
        <h3>
          {t("xiumi-projects.delivery_output")}
          {delivery && <span className="xp-tag">{t(`xiumi-projects.delivery_state_${delivery}`)}</span>}
        </h3>
        {pulls.length ? <ul className="xd-pulls">{pulls.map((pr) => <Pull key={pr.url} pr={pr} />)}</ul> : <p className="xp-muted">{t("xiumi-projects.delivery_no_output")}</p>}
      </section>
      {blocks && blocks.length > 0 && (
        <section>
          <h3>{t("xiumi-projects.delivery_blocks")}</h3>
          <ul className="xd-plain">{blocks.map((b) => <li key={b.id}>{b.title}</li>)}</ul>
        </section>
      )}
      {created && updated && <p className="xp-muted">{t("xiumi-projects.delivery_dates", { created, updated })}</p>}
    </div>
  );
}
