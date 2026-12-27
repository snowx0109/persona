// The cat, drawn in four poses (xiumi-drawings.ts). The tail is a picture of its own under the body, so it moves as a
// layer and nothing is painted again.
import type { PetPose } from "../../lib/xiumi-pet";
import { DRAWINGS, HEAD, type Drawing, type Shape } from "./xiumi-drawings";

const draw = (shapes: readonly Shape[]) => shapes.map(([color, d]) => <path key={d} className={`xiumi-${color}`} d={d} />);

function Eye({ x, wide }: { x: number; wide: boolean }) {
  const r = wide ? 2.05 : 1.85;
  return (
    <>
      <circle className="xiumi-iris" cx={x} cy=".4" r={r} />
      <circle className="xiumi-pupil" cx={x} cy=".4" r={wide ? 1 : 0.9} />
      <circle className="xiumi-glint" cx={x + 0.65} cy="-.25" r=".5" />
      <path className="xiumi-lash" d={`M${x - r} .1A${r} ${r} 0 0 1 ${x + r} .1`} />
    </>
  );
}

function Head({ x, y, tilt, size, eyes }: Drawing["head"]) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt}) scale(${size})`}>
      {draw(HEAD)}
      {eyes === "closed"
        ? <path className="xiumi-lid" d="M-6.5 .3Q-4.5 2 -2.7 .9M6.5 .3Q4.5 2 2.7 .9" />
        : <><Eye x={-4.5} wide={eyes === "wide"} /><Eye x={4.5} wide={eyes === "wide"} /></>}
    </g>
  );
}

/** The cat in `pose`; `still` holds it in the pose without moving. Decorative: what holds it names it. */
export function XiumiCat({ pose, still = false }: { pose: PetPose; still?: boolean }) {
  const { tail, root, body, head } = DRAWINGS[pose];
  return (
    <span key={pose} aria-hidden className="xiumi-cat" data-pose={pose} data-still={still || undefined}>
      {tail.length > 0 && <svg viewBox="0 0 64 48" className="xiumi-tail" style={{ transformOrigin: root }}>{draw(tail)}</svg>}
      <svg viewBox="0 0 64 48" className="xiumi-body">{draw(body)}<Head {...head} /></svg>
      {pose === "sleep" && (
        <svg viewBox="0 0 64 48" className="xiumi-dream">
          <path d="M38 14H43L38 20H43M47 6H50.6L47 10.4H50.6" />
        </svg>
      )}
    </span>
  );
}
