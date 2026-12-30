// Which pet lives in which part of the house, and how that changes from time to time. Pure; Pets.tsx picks the moment.
import type { PetId } from "../../lib/xiumi-pet";
import { DOWN_MOST } from "./floor";

export interface Roster {
  /** Along the way through the house (floor.ts), the lower floor first. */
  order: readonly PetId[];
  /** The last one is upstairs. */
  up: boolean;
}

type Random = () => number;

/** `roster` for the pets now chosen: those that stay keep their order, and who is new comes in at the end. */
export function settle(roster: Roster, chosen: readonly PetId[]): Roster {
  const order = [...roster.order.filter((pet) => chosen.includes(pet)), ...chosen.filter((pet) => !roster.order.includes(pet))];
  const up = order.length > DOWN_MOST || (roster.up && order.length > 0);
  if (up === roster.up && order.length === roster.order.length && order.every((pet, i) => pet === roster.order[i])) return roster;
  return { order, up };
}

export function firstRoster(chosen: readonly PetId[], random: Random): Roster {
  const order = [...chosen];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return settle({ order, up: random() < 0.5 }, chosen);
}

/** The next arrangement once the pet at `nth` feels like a change: it trades places with a neighbour that is free too, or
 *  takes the stairs alone while the floor it goes to has room. Nothing while neither can be. */
export function change({ order, up }: Roster, nth: number, free: (nth: number) => boolean, random: Random): Roster | undefined {
  const open: Roster[] = [];
  for (const other of [nth - 1, nth + 1]) {
    if (other < 0 || other >= order.length || !free(other)) continue;
    const next = [...order];
    [next[nth], next[other]] = [next[other], next[nth]];
    open.push({ order: next, up });
  }
  if (nth === order.length - 1 && order.length <= DOWN_MOST) open.push({ order, up: !up });
  return open.length ? open[Math.floor(random() * open.length)] : undefined;
}
