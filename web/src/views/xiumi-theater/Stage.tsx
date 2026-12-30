// The loft with whoever is in it. The picture is of an empty house; each person is a cut-out of the same picture, laid
// exactly over its place, so none of them may be moved or scaled on its own. Nothing is drawn around or behind it.
import { useId, useRef, type CSSProperties } from "react";
import { t } from "../../i18n";
import manifest from "./assets/manifest.json";
import picture from "./assets/room-empty.webp";
import { Pets } from "./Pets";
import { useWidth } from "./room";
import type { Seating } from "./seats";
import type { DeskId, TheaterAgent } from "./types";
import { justStopped, statusLine, whoLine } from "./words";

type SlotId = keyof typeof manifest.slots;

const PEOPLE = import.meta.glob<string>("./assets/{lead,desk,sofa}*.webp", { eager: true, query: "?url", import: "default" });
/** From the back of the house to its front. */
const DEPTH: readonly DeskId[] = ["desk3", "desk2", "desk1"];
/** The beam from the lead to each desk, clear of every face, in the picture's own px. */
const BEAM: Record<DeskId, { path: string; to: [number, number] }> = {
  desk1: { path: "M352,318 C196,372 176,470 214,566", to: [214, 566] },
  desk2: { path: "M392,330 C432,392 430,458 372,520", to: [372, 520] },
  desk3: { path: "M430,322 C540,352 572,416 528,486", to: [528, 486] },
};
const SPARKS = [{ r: 5, begin: "-1.57s" }, { r: 3.4, begin: "-1.38s" }];
const VIEW = `0 0 ${manifest.canvas.width} ${manifest.canvas.height}`;

const place = (slot: SlotId): CSSProperties => {
  const { leftPct, topPct, widthPct, heightPct } = manifest.slots[slot];
  return { left: `${leftPct}%`, top: `${topPct}%`, width: `${widthPct}%`, height: `${heightPct}%` };
};

/** One person's cut-outs, one per pose, over each other: only the current pose shows, and a change fades. */
function Figure({ slot, pose }: { slot: SlotId; pose: string }) {
  return (
    <span className="xth-figure" aria-hidden>
      {Object.entries(manifest.slots[slot].states).map(([name, file]) => (
        <img key={name} src={PEOPLE[`./assets/${file}`]} alt="" draggable={false} data-pose={name} data-on={name === pose || undefined} />
      ))}
    </span>
  );
}

/** Who sits there and what it does, over its head while it is pointed at. */
function Tip({ who, lines }: { who: string; lines: readonly string[] }) {
  return (
    <span className="xth-tip" aria-hidden>
      <b>{who}</b>
      {lines.filter(Boolean).map((line) => <span key={line}>{line}</span>)}
    </span>
  );
}

function Person({ slot, pose, agent, now, onOpen }: {
  slot: SlotId; pose: string; agent: TheaterAgent; now: number; onOpen: (agent: TheaterAgent) => void;
}) {
  const line = statusLine(agent, now);
  return (
    <button type="button" className="xth-seat" data-slot={slot} data-state={agent.state} style={place(slot)} onClick={() => onOpen(agent)}
      aria-label={t("xiumi-theater.open_agent", { name: agent.name, status: agent.state === "working" ? line : `${line} · ${agent.job}` })}>
      <Figure slot={slot} pose={pose} />
      {agent.state === "waiting" && <i className="xth-hand" aria-hidden />}
      <Tip who={whoLine(agent)} lines={agent.state === "working" ? [line] : [agent.job, line]} />
    </button>
  );
}

/** The beams to the desks in use: from the lead to one at work, and dashed back to the lead from one that waits. */
function Beams({ desks, still }: { desks: Seating["desks"]; still: boolean }) {
  const glow = `${useId().replace(/[^\w-]/g, "")}-glow`;
  const lit = DEPTH.flatMap((desk) => (desks[desk] ? [{ desk, state: desks[desk].state, waiting: desks[desk].state === "waiting", ...BEAM[desk] }] : []));
  if (!lit.length) return null;
  return (
    <svg className="xth-fx" viewBox={VIEW} aria-hidden>
      <filter id={glow} x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="5" /></filter>
      {lit.map(({ desk, state, waiting, path, to }) => (
        <g key={desk} data-beam={desk} data-state={state} className="xth-beam">
          <path d={path} strokeWidth="9" opacity=".2" filter={`url(#${glow})`} />
          <path d={path} strokeWidth="2.4" opacity=".6" strokeDasharray={waiting ? "9 9" : undefined} />
          <circle transform={`translate(${to[0]} ${to[1]}) scale(1 .577)`} r="5" className="xth-spark" />
          {!still && SPARKS.map(({ r, begin }) => (
            <circle key={r} r={r} className="xth-spark">
              <animateMotion dur="3.2s" begin={begin} repeatCount="indefinite" calcMode="linear" keyTimes="0;1" keyPoints={waiting ? "1;0" : "0;1"} path={path} />
            </circle>
          ))}
        </g>
      ))}
    </svg>
  );
}

export interface Lead { name: string; line: string; dispatching: boolean }

export function Stage({ lead, desks, standby, still, paused = false, now, onOpen }: {
  lead: Lead;
  desks: Seating["desks"];
  /** The Agent on the sofa. */
  standby: TheaterAgent | undefined;
  still: boolean;
  /** Something else covers it. */
  paused?: boolean;
  now: number;
  onOpen: (agent: TheaterAgent) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const quiet = still || paused;
  return (
    <div ref={box} className="xth-stage" data-testid="xiumi-theater-stage" style={{ aspectRatio: `${manifest.canvas.width} / ${manifest.canvas.height}` }}>
      <img className="xth-house" src={picture} alt="" draggable={false} />
      <div className="xth-seat" data-slot="lead" style={place("lead")} role="img" aria-label={`${lead.name} · ${lead.line}`}>
        <Figure slot="lead" pose={lead.dispatching ? "working" : "idle"} />
        <Tip who={`${lead.name} · ${t("xiumi-theater.lead_role")}`} lines={[lead.line]} />
      </div>
      {DEPTH.map((desk) => {
        const agent = desks[desk];
        return agent && <Person key={desk} slot={desk} pose={agent.state === "waiting" ? "need" : "working"} agent={agent} now={now} onOpen={onOpen} />;
      })}
      {standby && <Person slot="sofa" pose={justStopped(standby, now) ? "working" : "idle"} agent={standby} now={now} onOpen={onOpen} />}
      <Beams desks={desks} still={quiet} />
      <Pets width={width} picture={picture} paused={paused} />
    </div>
  );
}
