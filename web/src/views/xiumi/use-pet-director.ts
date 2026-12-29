import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { PET_KIND, type PetId } from "../../lib/xiumi-pet";
import { pickDuet, planDuet, type DuetKind, type Rest } from "./pet-duets";
import { between, type PetRange, type Step } from "./pet-play";

/** A pet's steps in a duet. After the last one it waits for the others. */
export type Part = readonly Step[];

interface Show {
  /** For whom and which parts of the header it was planned; any other makes it void. */
  cast: string;
  kind: DuetKind;
  left: number;
  /** When it is over, on performance.now()'s clock. */
  until: number;
  parts: readonly (Part | undefined)[];
}

/** How long, in ms, the pets keep to themselves before the first duet and after each one. It then waits for two
 *  neighbours that happen to rest at the same moment, so nobody's act is cut short for it. */
export const FIRST_MS = [25_000, 45_000] as const;
const PAUSE_MS = [60_000, 120_000] as const;

const within = ([from, to]: readonly [number, number]) => between(Math.random, from, to);

interface Options {
  pets: readonly PetId[];
  ranges: readonly PetRange[];
  /** The pets may play together. When this ends, a duet under way ends with it. */
  open: boolean;
}

/** Brings two neighbours together now and then. Each pet says through `rest` when it is between two acts, and that it no
 *  longer is; `parts` is what each has to do for a duet instead of its own acts. */
export function usePetDirector({ pets, ranges, open }: Options) {
  const [show, setShow] = useState<Show | null>(null);
  const cast = ranges.map(({ left, right }, i) => `${pets[i]} ${left} ${right}`).join();
  const may = open && ranges.length > 1;
  const on = may && show?.cast === cast ? show : null;

  const rests = useRef<(Rest | undefined)[]>([]);
  const notBefore = useRef(0);
  const last = useRef<DuetKind>(undefined);
  const now = useRef({ pets, ranges, cast, may, on });
  useLayoutEffect(() => {
    now.current = { pets, ranges, cast, may, on };
  });

  useLayoutEffect(() => {
    if (!may) return;
    notBefore.current = Math.max(notBefore.current, performance.now() + within(FIRST_MS));
    return () => setShow(null);
  }, [may, cast]);

  const until = on?.until;
  useLayoutEffect(() => {
    if (until === undefined) return;
    const timer = window.setTimeout(() => setShow(null), until - performance.now());
    return () => {
      window.clearTimeout(timer);
      notBefore.current = performance.now() + within(PAUSE_MS);
    };
  }, [until]);

  const rest = useCallback((nth: number, at: Rest | undefined) => {
    rests.current[nth] = at;
    const { pets, ranges, cast, may, on } = now.current;
    if (!at || !may) return;
    const time = performance.now();
    if (on) {
      // the dogs lie down as they come to rest, and watch over two cats that sleep
      if (on.kind !== "cuddle" || PET_KIND[pets[nth]] !== "dog") return;
      const lie: Step = { pose: "lie", x: at.x, face: nth > on.left ? "left" : "right", move: 0, ms: Math.max(0, on.until - time) };
      setShow((was) => was && was.until === on.until ? { ...was, parts: ranges.map((_, i) => (i === nth ? [lie] : was.parts[i])) } : was);
      return;
    }
    if (time < notBefore.current) return;
    const found = pickDuet(pets, rests.current, nth, last.current, Math.random);
    if (!found) return;
    const { kind, left } = found;
    const actor = (i: number) => ({ pet: pets[i], lane: ranges[i], at: rests.current[i]! });
    const { parts, ms } = planDuet(kind, actor(left), actor(left + 1), Math.random);
    last.current = kind;
    setShow({ cast, kind, left, until: time + ms, parts: ranges.map((_, i) => parts[i - left]) });
  }, []);

  return { parts: on?.parts, rest };
}
