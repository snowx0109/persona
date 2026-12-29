// What the pets play with. A toy lies in its pet's part of the header, never over a button.
import type { PetKind } from "../../lib/xiumi-pet";
import type { Ball, Bubble } from "./pet-play";

const Yarn = () => (
  <>
    <circle className="xiumi-yarn" cx="10" cy="10" r="9.2" />
    <path className="xiumi-thread" d="M2.6 6.6Q9 5.4 14.6 2.4M1.4 11.4Q10.6 10 17.2 5M2.8 15.2Q12.4 13.6 18.8 8.4M7.4 18.4Q14.6 16.6 18.6 12.4M5.8 3.2Q4.6 9.6 7 18" />
  </>
);

const Tennis = () => (
  <>
    <circle className="xiumi-felt" cx="10" cy="10" r="9.2" />
    <path className="xiumi-seam" d="M4.2 3.2Q9.6 10 4.2 16.8M15.8 3.2Q10.4 10 15.8 16.8" />
  </>
);

/** The ball, rolled to its place: a cat's is yarn, a dog's is for tennis. */
export function PetBall({ ball, kind }: { ball: Ball; kind: PetKind }) {
  return (
    <span aria-hidden className="xiumi-ball" data-kind={kind} style={{ transform: `translateX(${ball.x}px)` }}>
      <svg viewBox="0 0 20 20" style={{ transform: `rotate(${ball.spin}deg)` }}>{kind === "cat" ? <Yarn /> : <Tennis />}</svg>
    </span>
  );
}

/** The heart or the note over two pets that greet each other. */
export function PetBubble({ bubble }: { bubble: Bubble }) {
  return (
    <span aria-hidden className="xiumi-bubble" data-kind={bubble.kind} style={{ transform: `translateX(${bubble.x}px)` }}>
      <svg viewBox="0 0 20 20">
        {bubble.kind === "heart"
          ? <path className="xiumi-heart" d="M10 17.4C4.6 13.6 1.8 10.6 1.8 7.2C1.8 4.6 3.8 2.8 6 2.8C7.8 2.8 9.2 3.8 10 5.4C10.8 3.8 12.2 2.8 14 2.8C16.2 2.8 18.2 4.6 18.2 7.2C18.2 10.6 15.4 13.6 10 17.4Z" />
          : <path className="xiumi-note" d="M7.4 15.4V4.4L16.4 2.6V13.4M7.4 15.4A2.5 2.1 0 1 1 2.4 15.4A2.5 2.1 0 1 1 7.4 15.4M16.4 13.4A2.5 2.1 0 1 1 11.4 13.4A2.5 2.1 0 1 1 16.4 13.4" />}
      </svg>
    </span>
  );
}

/** The feather on its string, let down in front of the lifted paw. */
export function Wand() {
  return (
    <svg viewBox="0 0 64 48" className="xiumi-wand">
      <path className="xiumi-string" d="M9 -5Q11 3 7.4 9.6" />
      <path className="xiumi-feather" d="M7.6 9.2C11.4 12.4 11 18.6 6.4 23.4C2.6 19.4 2.8 12.6 7.6 9.2Z" />
      <path className="xiumi-quill" d="M7.5 10Q7.4 16 6.5 22M7.3 14.4L9.4 13.4M7.3 14.8L5 13.8M7 18L9.2 17M7 18.4L4.6 17.4" />
    </svg>
  );
}

/** The bone between the front paws of a dog that lies down. */
export function Bone() {
  return (
    <svg viewBox="0 0 64 48" className="xiumi-chew">
      <path className="xiumi-bone" d="M9.4 38.4C8 36.4 4.8 37.2 5 39.6C2.8 40 3 43 5.2 43.2C5.6 45.4 8.8 45.4 9.6 43.2L21.4 42.4C22.6 44.4 25.6 43.6 25.4 41.4C27.6 40.8 27.2 37.8 25 37.8C24.4 35.6 21.4 35.8 21 37.8Z" />
    </svg>
  );
}
