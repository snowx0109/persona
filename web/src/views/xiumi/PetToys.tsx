// What the cat plays with. A toy lies in the header's free space too, never over a button.
import type { Ball } from "./pet-play";

/** The ball of yarn, rolled to its place. */
export function YarnBall({ ball }: { ball: Ball }) {
  return (
    <span aria-hidden className="xiumi-ball" style={{ transform: `translateX(${ball.x}px)` }}>
      <svg viewBox="0 0 20 20" style={{ transform: `rotate(${ball.spin}deg)` }}>
        <circle className="xiumi-yarn" cx="10" cy="10" r="9.2" />
        <path className="xiumi-thread" d="M2.6 6.6Q9 5.4 14.6 2.4M1.4 11.4Q10.6 10 17.2 5M2.8 15.2Q12.4 13.6 18.8 8.4M7.4 18.4Q14.6 16.6 18.6 12.4M5.8 3.2Q4.6 9.6 7 18" />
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
