// The pets' day by the clock of the computer they are shown on: asleep at night, slow around it, and lively in between.

export type Part = "night" | "dawn" | "day" | "dusk";
export type Clock = () => Date;

export interface Hours {
  part: Part;
  /** How much of the day's appetite for toys and running it has, from 0 to 1. */
  play: number;
}

export const DAY: Hours = { part: "day", play: 1 };
export const clock: Clock = () => new Date();

const at = (hour: number, minute: number) => hour * 60 + minute;
const DAWN = at(7, 0);
const MORNING = at(8, 30);
const DUSK = at(21, 30);
const NIGHT = at(23, 30);
/** The most of `play` there is outside the day, where the slow hours meet it. */
const SLOW = 0.5;

/** Dawn warms up toward the day and dusk winds down toward the night. */
export function hoursOf(date: Date): Hours {
  const now = at(date.getHours(), date.getMinutes());
  if (now < DAWN || now >= NIGHT) return { part: "night", play: 0 };
  if (now < MORNING) return { part: "dawn", play: (SLOW * (now - DAWN)) / (MORNING - DAWN) };
  if (now < DUSK) return DAY;
  return { part: "dusk", play: (SLOW * (NIGHT - now)) / (NIGHT - DUSK) };
}
