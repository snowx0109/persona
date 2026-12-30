import { t } from "../../i18n";
import { formatTokens } from "../../lib/tokens";
import type { ModelUsage, Tokens, Usage } from "./delivery";
import { reasonText } from "./words";
import { runName } from "./RunsTab";

const KINDS = ["input", "output", "cache_read", "cache_write"] as const;

// The same words as a reply's cost (lib/turn-cost.ts formatCost). Importing that file splits it from the chat's chunk,
// and the first screen would carry the new chunk's name.
const formatCost = (usd: number): string => (usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

/** A cost with its caveat; "Not known" is never written as $0. */
const costText = (usd: number | null, partial: boolean): string =>
  usd === null ? t("xiumi-projects.delivery_cost_unknown") : partial ? t("xiumi-projects.delivery_cost_least", { cost: formatCost(usd) }) : formatCost(usd);

const modelName = (m: ModelUsage): string => [m.model || t("xiumi-projects.delivery_model_unknown"), m.fast && t("xiumi-projects.delivery_model_fast")].filter(Boolean).join(" · ");

function Cells({ tokens }: { tokens: Tokens | null }) {
  return KINDS.map((k) => <td key={k}>{tokens ? formatTokens(tokens[k]) : "–"}</td>);
}

function Heads({ first }: { first: string }) {
  return (
    <thead>
      <tr>
        <th scope="col">{first}</th>
        {KINDS.map((k) => <th key={k} scope="col">{t(`xiumi-projects.delivery_tokens_${k}`)}</th>)}
        <th scope="col">{t("xiumi-projects.delivery_cost")}</th>
      </tr>
    </thead>
  );
}

export function UsageTab({ usage }: { usage: Usage }) {
  if (!usage.sessions_total) return <p className="xp-empty">{t("xiumi-projects.delivery_no_runs")}</p>;
  const { tokens } = usage;
  return (
    <div className="xd-sections">
      {usage.partial && (
        <p role="status" className="xd-warn">
          <b>{t("xiumi-projects.delivery_usage_partial")}</b> {t("xiumi-projects.delivery_usage_covered", { counted: usage.sessions_counted, total: usage.sessions_total })}
        </p>
      )}
      <dl className="xp-stats">
        <div>
          <dt>{t("xiumi-projects.delivery_tokens_total")}</dt>
          <dd>{tokens ? formatTokens(tokens.total) : "–"}</dd>
        </div>
        {KINDS.map((k) => (
          <div key={k}>
            <dt>{t(`xiumi-projects.delivery_tokens_${k}`)}</dt>
            <dd>{tokens ? formatTokens(tokens[k]) : "–"}</dd>
          </div>
        ))}
        <div>
          <dt>{t("xiumi-projects.delivery_cost")}</dt>
          <dd>{costText(usage.cost_usd, usage.cost_partial)}</dd>
        </div>
      </dl>
      <p className="xp-muted">{t("xiumi-projects.delivery_usage_hint")}</p>
      <section>
        <h3>{t("xiumi-projects.delivery_by_run")}</h3>
        <div className="xd-table">
          <table>
            <Heads first={t("xiumi-projects.delivery_run_heading")} />
            <tbody>
              {usage.runs.map((run) => (
                <tr key={run.n} data-state={run.state}>
                  <th scope="row">
                    {runName(run)}
                    {run.state !== "counted" && (
                      <span className="xd-why">{t(run.state === "partial" ? "xiumi-projects.delivery_run_counted_part" : "xiumi-projects.delivery_run_not_counted", { reason: reasonText(run.reason) })}</span>
                    )}
                    {run.running && <span className="xd-why">{t("xiumi-projects.delivery_run_growing")}</span>}
                  </th>
                  <Cells tokens={run.tokens} />
                  <td>{run.tokens ? costText(run.cost_usd, run.cost_partial) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {usage.models.length > 0 && (
        <section>
          <h3>{t("xiumi-projects.delivery_by_model")}</h3>
          <div className="xd-table">
            <table>
              <Heads first={t("xiumi-projects.delivery_model_heading")} />
              <tbody>
                {usage.models.map((m) => (
                  <tr key={modelName(m)}>
                    <th scope="row">{modelName(m)}</th>
                    <Cells tokens={m.tokens} />
                    <td>{costText(m.cost_usd, false)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
