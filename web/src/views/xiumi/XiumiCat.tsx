// The cat's four drawings: a yellow and white village cat with a white blaze. Each is 64 × 48 with the ground at 46. The
// tail is a picture of its own under the body, so it moves as a layer and nothing is painted again.
import type { ReactNode } from "react";
import type { PetPose } from "../../lib/xiumi-pet";

type Eyes = "closed" | "open" | "looking";

function Head({ x, y, eyes, tilt = 0, size = 1 }: { x: number; y: number; eyes: Eyes; tilt?: number; size?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt}) scale(${size})`}>
      <path className="xiumi-fur" d="M-10 -3 L-9.6 -12.4 Q-9.3 -13.6 -8.2 -12.8 L-2.6 -8 Z M10 -3 L9.6 -12.4 Q9.3 -13.6 8.2 -12.8 L2.6 -8 Z" />
      <path className="xiumi-pink" d="M-8.4 -5.6 L-8.3 -10 L-5.2 -7.4 Z M8.4 -5.6 L8.3 -10 L5.2 -7.4 Z" />
      <ellipse className="xiumi-white" rx="11.4" ry="9.4" />
      <path className="xiumi-patch" d="M-10.7 1.4 A10.8 8.8 0 0 1 -1.6 -8.7 C-1.4 -5 -3 -.6 -5 .6 C-7 1.8 -9 2 -10.7 1.4 Z M10.7 1.4 A10.8 8.8 0 0 0 1.6 -8.7 C1.4 -5 3 -.6 5 .6 C7 1.8 9 2 10.7 1.4 Z" />
      {eyes === "closed"
        ? <path className="xiumi-line" d="M-6.6 1.4 Q-4.7 3.2 -2.8 1.4 M2.8 1.4 Q4.7 3.2 6.6 1.4" />
        : (
          <>
            <ellipse className="xiumi-eye" cx="-4.6" cy="1" rx={eyes === "looking" ? 2.3 : 1.7} ry={eyes === "looking" ? 2.7 : 2.1} />
            <ellipse className="xiumi-eye" cx="4.6" cy="1" rx={eyes === "looking" ? 2.3 : 1.7} ry={eyes === "looking" ? 2.7 : 2.1} />
            <circle className="xiumi-glint" cx="-3.9" cy="0" r=".8" />
            <circle className="xiumi-glint" cx="5.3" cy="0" r=".8" />
          </>
        )}
      <path className="xiumi-nose" d="M-1.3 3.7 H1.3 L0 5.1 Z" />
      <path className="xiumi-line xiumi-thin" d="M-2.2 6.2 Q-1 7.2 0 5.9 Q1 7.2 2.2 6.2" />
    </g>
  );
}

const Tail = ({ d }: { d: string }) => (
  <>
    <path className="xiumi-tail-edge" d={d} />
    <path className="xiumi-tail-fur" d={d} />
  </>
);

/** `root`: where the tail turns, as parts of the drawing. */
const DRAWINGS: Record<PetPose, { tail: ReactNode; root: string; body: ReactNode }> = {
  sleep: {
    root: "87.5% 87.5%",
    tail: null,
    body: (
      <>
        <path className="xiumi-white" d="M12 46 C8 33 20 24.5 36 24.5 C51 24.5 60 33 59 42 Q58.6 46 54 46 Z" />
        <path className="xiumi-patch" d="M29 25.9 C44 23.5 57 31 58.2 40 C52 40.5 45 39 40 35 C36 32 30 31.5 29 25.9 Z" />
        <Tail d="M55.5 42.5 C48 45 40 44 33 42.8" />
        <Head x={18.5} y={35.5} eyes="closed" tilt={-7} />
      </>
    ),
  },
  work: {
    root: "81.2% 87.5%",
    tail: <Tail d="M52 42 C61 40 60 31 56.5 26 C54.5 22.5 56 19 58.5 18" />,
    body: (
      <>
        <path className="xiumi-white" d="M9 46 C7 34 13 25 22 26 C34 27 45 27 51 33 C55.5 37.5 56 42 54.5 46 Z" />
        <path className="xiumi-patch" d="M31 27.3 C41 27.5 47.5 29.5 51 33.8 C53.5 36.8 54.5 39.5 54.3 42.5 C48 43 44 39 40 36 C36 33 31.5 32 31 27.3 Z" />
        <path className="xiumi-line" d="M39 46 C38 41 43 38 47.5 40.5" />
        <path className="xiumi-white" d="M8 46 Q8 41.5 12.5 41.5 Q17 41.5 17 46 Z M18 46 Q18 41.5 22.5 41.5 Q27 41.5 27 46 Z" />
        <Head x={18.5} y={23} eyes="open" />
      </>
    ),
  },
  stretch: {
    root: "81.2% 45.8%",
    tail: <Tail d="M52.5 23 C60 21 61 13 56 6.5" />,
    body: (
      <>
        <path className="xiumi-white" d="M4 46 Q3 42 8 41.8 C16 41.5 21 38 26 32 C32 24.5 40 18.5 48 18.5 C56 18.5 58.5 26 57.5 33 L57 46 H49.5 L48.5 37.5 C42 38 38 41 33 43.5 C28 46 22 46 16 46 Z" />
        <path className="xiumi-patch" d="M33 25.8 C38 21.5 43 19.2 48 19.3 C55 19.4 57.5 26 56.7 32.5 C52 34.5 47 33 43.5 29.5 C41 27 36 28.5 33 25.8 Z" />
        <path className="xiumi-line xiumi-thin" d="M7 43.8 V46 M10 43.5 V46" />
        <Head x={20} y={31.5} eyes="closed" tilt={-10} />
      </>
    ),
  },
  sit: {
    root: "67.2% 89.6%",
    tail: <Tail d="M42 43.2 C50 44.5 55 40 52.5 34.5 C51.5 32 53 30 55 30" />,
    body: (
      <>
        <path className="xiumi-white" d="M19.5 46 C16.5 36 21 25 32 25 C43 25 47.5 36 44.5 46 Z" />
        <path className="xiumi-patch" d="M40 28.5 C45.5 33 46.5 40 44.3 45 C40 44 38 40 38.5 36 C38.8 33 38.5 31 40 28.5 Z M24 28.5 C19.5 32 18.5 37 19 40.5 C22.5 40 25 37 24.8 33.5 C24.7 31.5 24.8 30 24 28.5 Z" />
        <path className="xiumi-white" d="M25.5 46 Q25 38.5 28.5 38.5 Q32 38.5 32 46 Z M32 46 Q32 38.5 35.5 38.5 Q39 38.5 38.5 46 Z" />
        <Head x={32} y={17.5} eyes="looking" size={1.1} />
      </>
    ),
  },
};

/** The cat in `pose`; `still` holds it in the pose without moving. Decorative: what holds it names it. */
export function XiumiCat({ pose, still = false }: { pose: PetPose; still?: boolean }) {
  const { tail, root, body } = DRAWINGS[pose];
  return (
    <span key={pose} aria-hidden className="xiumi-cat" data-pose={pose} data-still={still || undefined}>
      {tail && <svg viewBox="0 0 64 48" className="xiumi-tail" style={{ transformOrigin: root }}>{tail}</svg>}
      <svg viewBox="0 0 64 48" className="xiumi-body">{body}</svg>
      {pose === "sleep" && (
        <svg viewBox="0 0 64 48" className="xiumi-dream">
          <path className="xiumi-line" d="M31 14 H36 L31 20 H36" />
          <path className="xiumi-line xiumi-thin" d="M40 6 H43.6 L40 10.4 H43.6" />
        </svg>
      )}
    </span>
  );
}
