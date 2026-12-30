// The loft at its full size, with everybody in it by name, what waits for the user and the tasks nobody works on yet.
import type { ReactNode } from "react";
import { t } from "../../i18n";
import { Dialog } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import type { Seating } from "./seats";
import { Stage, type Lead } from "./Stage";
import type { Decision, QueuedWork, Scene, TheaterAgent } from "./types";
import { reasonWord, statusLine, whoLine } from "./words";

const WIDTH = 880;

function Part({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  return (
    <section className="xth-part" data-part={name}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function Details({ open, scene, lead, desks, still, now, onClose, onAgent, onDecision, onTask }: {
  open: boolean;
  scene: Scene;
  lead: Lead;
  desks: Seating["desks"];
  still: boolean;
  now: number;
  onClose: () => void;
  onAgent: (agent: TheaterAgent) => void;
  onDecision: (decision: Decision) => void;
  onTask: (work: QueuedWork) => void;
}) {
  const { workers, standby, queue, decisions } = scene;
  return (
    <Dialog open={open} onClose={onClose} title={t("xiumi-theater.title")} width={WIDTH}>
      <div className="xth xth-details" data-testid="xiumi-theater-details">
        <Stage lead={lead} desks={desks} standby={standby[0]} still={still} now={now} onOpen={onAgent} />
        <div className="xth-who">
          <div className="xth-plate" data-slot="lead">
            <i aria-hidden />
            <span><b>{lead.name}</b><small>{t("xiumi-theater.lead_role")}</small></span>
            <span>{lead.line}</span>
          </div>
          {[...workers, ...standby].map((agent) => (
            <button key={agent.key} type="button" className="xth-plate" data-state={agent.state} onClick={() => onAgent(agent)}>
              <i aria-hidden />
              <span><b>{agent.job || agent.name}</b><small>{whoLine(agent)}</small></span>
              <span>{statusLine(agent, now, false)}</span>
            </button>
          ))}
        </div>
        <div className="xth-rest">
          {decisions.length > 0 && (
            <Part name="decisions" title={t("xiumi-theater.decide", { count: decisions.length })}>
              {decisions.map((decision) => (
                <button key={decision.key} type="button" className="xth-row" data-state="waiting" onClick={() => onDecision(decision)}>
                  <span>{decision.title || t("xiumi-theater.waiting")}</span><Icon name="chevron-right" size={13} />
                </button>
              ))}
            </Part>
          )}
          <Part name="queue" title={t("xiumi-theater.queue")}>
            {queue.map((work) => (
              <button key={work.key} type="button" className="xth-row" onClick={() => onTask(work)}>
                <span>{work.title}</span><small>{reasonWord(work)}</small>
              </button>
            ))}
            {!queue.length && <p>{t("xiumi-theater.queue_empty")}</p>}
          </Part>
        </div>
      </div>
    </Dialog>
  );
}
