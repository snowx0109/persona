// The loft with whoever is in it. The picture is of an empty room; each person is a cut-out of the same picture with
// soft edges, laid exactly over its place, so none of them may be moved or scaled on its own.
import { useId, type CSSProperties, type ReactNode } from "react";
import { t } from "../../i18n";
import manifest from "./assets/manifest.json";
import loft from "./assets/loft-empty.webp";
import { DESKS, type Seating } from "./seats";
import { STAGE } from "./stage-size";
import type { DeskId, TheaterAgent } from "./types";
import { justStopped, roleWord, statusLine } from "./words";

type StationId = keyof typeof manifest.stations;

const SPRITES = import.meta.glob<string>("./assets/sprite-*.webp", { eager: true, query: "?url", import: "default" });
const SCALE = STAGE.width / manifest.width;
/** What the stage cuts off the picture's top. */
const CUT = 10;
const percent = (value: number, of: number) => `${(value / of) * 100}%`;
const at = (x: number, y: number): CSSProperties => ({ left: percent(x, STAGE.width), top: percent(y, STAGE.height) });
const PICTURE: CSSProperties = { top: percent(-CUT, STAGE.height), height: percent(manifest.height * SCALE, STAGE.height) };

/** Where the tip of each name plate points, above the head and clear of every face. */
const PLATE: Record<StationId, CSSProperties> = {
  lead: at(696.3, 135.1), dev: at(432.7, 256.3), core: at(139.7, 235.3), astra: at(893.6, 233.3), ark: at(1081.5, 268.9),
};
/** The beam from the lead to each desk, and the spot on the floor where it lands. */
const BEAM: Record<DeskId, { path: string; from: [number, number]; to: [number, number] }> = {
  dev: { path: "M650.1,203 C578.9,188.6 528.5,343.4 480.3,427.6", from: [650, 203], to: [480.3, 427.6] },
  core: { path: "M651.1,193 C492.5,109.4 303.9,128.8 285.1,361.4", from: [651, 193], to: [285.1, 361.4] },
  astra: { path: "M780.5,249.8 C812.9,278.6 816.5,343.4 809.3,409.6", from: [780, 250], to: [809.3, 409.6] },
};
const SPARKS = [{ r: 3, begin: "-1.57s" }, { r: 2.1, begin: "-1.4s" }, { r: 1.4, begin: "-1.26s" }];
const VIEW = `0 0 ${STAGE.width} ${STAGE.height}`;

/** One person's cut-outs, one per pose, over each other: only the current pose shows, and a change fades. */
function Figure({ station, pose }: { station: StationId; pose: string }) {
  const { x, y, w, h, sprites } = manifest.stations[station];
  const place: CSSProperties = {
    ...at(x * SCALE, y * SCALE - CUT), width: percent(w * SCALE, STAGE.width), height: percent(h * SCALE, STAGE.height),
  };
  return (
    <span className="xth-figure" style={place} aria-hidden>
      {Object.entries(sprites).map(([name, file]) => (
        <img key={name} src={SPRITES[`./assets/${file}`]} alt="" draggable={false} data-pose={name} data-on={name === pose || undefined} />
      ))}
    </span>
  );
}

function Plate({ station, name, role, line, tip }: { station: StationId; name: string; role?: string; line: string; tip?: string }) {
  return (
    <span className="xth-plate" style={PLATE[station]} title={tip}>
      <span className="xth-plate-name"><i className="xth-dot" aria-hidden /><b>{name}</b>{role && <span>{role}</span>}</span>
      <span className="xth-plate-line">{line}</span>
    </span>
  );
}

function Person({ station, pose, agent, now, onOpen }: {
  station: StationId; pose: string; agent: TheaterAgent; now: number; onOpen: (agent: TheaterAgent) => void;
}) {
  const line = statusLine(agent, now);
  const tip = [[agent.name, roleWord(agent.role)].filter(Boolean).join(" · "), agent.job, line].filter((part, nth, all) => part && all.indexOf(part) === nth).join("\n");
  return (
    <button type="button" className="xth-seat" data-station={station} data-state={agent.state} onClick={() => onOpen(agent)}
      aria-label={t("xiumi-theater.open_agent", { name: agent.name, status: agent.state === "working" ? line : `${line} · ${agent.job}` })}>
      <Figure station={station} pose={pose} />
      <Plate station={station} name={agent.name} role={roleWord(agent.role)} line={line} tip={tip} />
    </button>
  );
}

/** The beams to the desks in use: from the lead to one at work, and dashed back to the lead from one that waits. */
function Beams({ desks, still }: { desks: Seating["desks"]; still: boolean }) {
  const id = useId().replace(/[^\w-]/g, "");
  const lit = DESKS.flatMap((desk) => (desks[desk] ? [{ desk, waiting: desks[desk].state === "waiting", ...BEAM[desk] }] : []));
  if (!lit.length) return null;
  return (
    <>
      <svg className="xth-fx" viewBox={VIEW} aria-hidden>
        <defs>
          <filter id={`${id}-glow`} x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="3.2" /></filter>
          {lit.map(({ desk, from, to }) => (
            <linearGradient key={desk} id={`${id}-${desk}`} gradientUnits="userSpaceOnUse" x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]}>
              <stop offset="0" className="xth-beam-start" /><stop offset="1" className="xth-beam-end" data-station={desk} data-state={desks[desk]?.state} />
            </linearGradient>
          ))}
        </defs>
        {lit.map(({ desk, waiting, path, to }) => (
          <g key={desk} data-beam={desk} data-station={desk} data-state={desks[desk]?.state} className="xth-beam">
            <path d={path} stroke="currentColor" strokeWidth="7" opacity=".22" filter={`url(#${id}-glow)`} />
            <path d={path} stroke={`url(#${id}-${desk})`} strokeWidth="2" strokeDasharray={waiting ? "7 6" : undefined} />
            <g transform={`translate(${to[0]} ${to[1]}) scale(1 .577)`}>
              <circle r="8.5" stroke="currentColor" strokeWidth="1.6" opacity=".9" />
              <circle r="3.4" fill="currentColor" />
            </g>
          </g>
        ))}
      </svg>
      {!still && (
        <svg className="xth-fx" viewBox={VIEW} aria-hidden>
          {lit.map(({ desk, waiting, path, to }) => (
            <g key={desk} data-station={desk} data-state={desks[desk]?.state} className="xth-beam">
              {SPARKS.map(({ r, begin }) => (
                <g key={r}>
                  <circle r={r * 2.4} fill="currentColor" opacity=".28" />
                  <circle r={r} className="xth-spark" />
                  <animateMotion dur="2.8s" begin={begin} repeatCount="indefinite" calcMode="linear" keyTimes="0;1" keyPoints={waiting ? "1;0" : "0;1"} path={path} />
                </g>
              ))}
              <circle transform={`translate(${to[0]} ${to[1]}) scale(1 .577)`} r="8.5" stroke="currentColor" strokeWidth="1.4" opacity="0">
                <animate attributeName="r" values="8;19" dur="2.2s" repeatCount="indefinite" />
                <animate attributeName="opacity" values=".7;0" dur="2.2s" repeatCount="indefinite" />
              </circle>
            </g>
          ))}
        </svg>
      )}
    </>
  );
}

/** The sleeping cat's breath, and the steam of the coffee while somebody drinks it. */
function Ambience({ coffee }: { coffee: boolean }) {
  return (
    <svg className="xth-fx xth-ambience" viewBox={VIEW} aria-hidden>
      <text x="688" y="359" fontSize="8" opacity=".85">z</text>
      <text x="694" y="351" fontSize="10.5" opacity=".6">z</text>
      {coffee && [1072.9, 1078.4].map((x) => <path key={x} d={`M${x},395.4 c-2,-3 2,-5 0,-7 s1.5,-4 0,-6`} strokeWidth="2.2" />)}
    </svg>
  );
}

export function Stage({ lead, desks, standby, still, now, onOpen, children }: {
  lead: { name: string; line: string; dispatching: boolean };
  desks: Seating["desks"];
  /** The Agent in the coffee corner. */
  standby: TheaterAgent | undefined;
  still: boolean;
  now: number;
  onOpen: (agent: TheaterAgent) => void;
  children?: ReactNode;
}) {
  return (
    <div className="xth-stage" data-testid="xiumi-theater-stage">
      <img className="xth-loft" src={loft} alt="" draggable={false} style={PICTURE} />
      <div className="xth-seat" data-station="lead" data-pose={lead.dispatching ? "dispatch" : "calm"}>
        <Figure station="lead" pose={lead.dispatching ? "dispatch" : "calm"} />
        <Plate station="lead" name={lead.name} role={t("xiumi-theater.lead_role")} line={lead.line} tip={`${lead.name}\n${lead.line}`} />
      </div>
      {DESKS.map((desk) => {
        const agent = desks[desk];
        return agent && <Person key={desk} station={desk} pose={agent.state === "waiting" ? "waiting" : "working"} agent={agent} now={now} onOpen={onOpen} />;
      })}
      {standby && <Person station="ark" pose={justStopped(standby, now) ? "ready" : "rest"} agent={standby} now={now} onOpen={onOpen} />}
      <Beams desks={desks} still={still} />
      <Ambience coffee={Boolean(standby)} />
      <div className="xth-shade" aria-hidden />
      {children}
    </div>
  );
}
