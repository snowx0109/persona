// A pet, in one of its poses (pet-looks.ts). The tail and the legs are pictures of their own, so they move as layers and
// nothing is painted again.
import type { CSSProperties } from "react";
import { PET_KIND, type PetId, type PetPose } from "../../lib/xiumi-pet";
import type { Drawing, Eyes, Limb, Shape } from "./pet-drawings";
import { LOOKS } from "./pet-looks";
import { Bone, Wand } from "./PetToys";

const draw = (shapes: readonly Shape[]) => shapes.map(([color, d]) => <path key={d} className={`xiumi-${color}`} d={d} />);

function Eye({ x, eyes, wide }: { x: number; eyes: Eyes; wide: boolean }) {
  const r = eyes.r + (wide ? 0.2 : 0);
  const lash = eyes.y - 0.3;
  return (
    <>
      <circle className="xiumi-iris" cx={x} cy={eyes.y} r={r} />
      <circle className="xiumi-pupil" cx={x} cy={eyes.y} r={eyes.pupil + (wide ? 0.1 : 0)} />
      <circle className="xiumi-glint" cx={x + 0.65} cy={eyes.y - 0.65} r={eyes.glint} />
      <path className="xiumi-lash" d={`M${x - r} ${lash}A${r} ${r} 0 0 1 ${x + r} ${lash}`} />
    </>
  );
}

function Lids({ mid = 0, x, y }: Eyes) {
  const lid = (side: 1 | -1) => `M${mid + side * (x + 2)} ${y - 0.1}Q${mid + side * x} ${y + 1.6} ${mid + side * (x - 1.8)} ${y + 0.5}`;
  return <path className="xiumi-lid" d={lid(-1) + lid(1)} />;
}

function Head({ pet, state }: { pet: PetId; state: Drawing["head"]["eyes"] }) {
  const { head, eyes } = LOOKS[pet];
  const { mid = 0, x } = eyes;
  return (
    <>
      {draw(head)}
      {state === "closed" ? <Lids {...eyes} /> : [mid - x, mid + x].map((at) => <Eye key={at} x={at} eyes={eyes} wide={state === "wide"} />)}
    </>
  );
}

/** `--at` is how the pose holds the limb; what moves it starts from there (xiumi-pet.css). */
const limb = ({ root, shapes, at = "rotate(0)" }: Limb, className: string) => (
  <svg key={root} viewBox="0 0 64 48" className={className} style={{ transformOrigin: root, "--at": at } as CSSProperties}>{draw(shapes)}</svg>
);

/** `pet` in `pose`; `still` holds it in the pose without moving. Decorative: what holds it names it. */
export function PetFigure({ pet, pose, still = false }: { pet: PetId; pose: PetPose; still?: boolean }) {
  const { poses } = LOOKS[pet];
  const { tail, root, legs, body, paw, head } = poses[pose] ?? poses.idle;
  return (
    <span key={pose} aria-hidden className="xiumi-figure" data-pet={pet} data-kind={PET_KIND[pet]} data-pose={pose} data-still={still || undefined}>
      {tail.length > 0 && <svg viewBox="0 0 64 48" className="xiumi-tail" style={{ transformOrigin: root }}>{draw(tail)}</svg>}
      {legs?.map((leg) => limb(leg, "xiumi-leg"))}
      <svg viewBox="0 0 64 48" className="xiumi-body">
        {draw(body)}
        <g transform={`translate(${head.x} ${head.y}) rotate(${head.tilt}) scale(${head.size})`}><Head pet={pet} state={head.eyes} /></g>
      </svg>
      {paw && limb(paw, "xiumi-paw")}
      {pose === "reach" && <Wand />}
      {pose === "chew" && <Bone />}
      {pose === "sleep" && (
        <svg viewBox="0 0 64 48" className="xiumi-dream">
          <path d="M38 14H43L38 20H43M47 6H50.6L47 10.4H50.6" />
        </svg>
      )}
    </span>
  );
}

/** Just its face, for a button that stands for it. */
export const PetFace = ({ pet }: { pet: PetId }) => (
  <span aria-hidden className="xiumi-face-icon" data-pet={pet}>
    <svg viewBox="-17 -17.5 34 34"><Head pet={pet} state="open" /></svg>
  </span>
);
