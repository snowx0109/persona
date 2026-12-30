import { useLayoutEffect, useRef, useState } from "react";
import type { PetKind, PetMood } from "../../lib/xiumi-pet";
import { hoursOf, type Clock } from "./pet-hours";
import { wayHome, type Rest } from "./pet-duets";
import { awakeFor, PET, clampPet, fits, nextAct, stillSteps, type Mind, type PetRange, type Step } from "./pet-play";
import type { Part } from "./use-pet-director";

/** A pet as it is drawn now: a step, and whether it walks to its place (`move`) or is there at once. */
export type Scene = Omit<Step, "ms">;

interface Options {
  kind: PetKind;
  /** Its place among the pets shown: each starts to play a little after the one before it. */
  nth: number;
  mood: PetMood;
  range: PetRange;
  /** All the pets' room; only `part` takes a pet out of its own. */
  whole: PetRange;
  /** What it does with another pet, instead of its own acts for as long as it is there. */
  part: Part | undefined;
  /** Told when it is between two acts, and with nothing that it no longer is. */
  onRest: (nth: number, at: Rest | undefined) => void;
  /** It moves nowhere and only changes its pose. */
  still: boolean;
  /** Nobody sees it: nothing goes on until they do. */
  hidden: boolean;
  now: Clock;
  /** Its walk to its own part from wherever else it is, for pets that also walk there when that part moves. Without it
   *  they are put there at once, and only run home from a duet. */
  stroll?: (range: PetRange, x: number) => Step[];
}

const START_MS = 1200; // it sits a moment before it starts to play
const NEXT_MS = 900; // and the next one that much longer
const SLEEPY = 2; // acts before its nap from which on it would rather sleep beside another

/** Carries a pet's acts out while it plays, and holds it where it is for everything else. */
export function usePetPlay({ kind, nth, mood, range, whole, part, onRest, still, hidden, now: clock, stroll }: Options): Scene {
  const [scene, setScene] = useState<Scene>(() => ({ pose: mood === "play" ? "idle" : mood, face: "left", x: range.right - PET, move: 0 }));
  const now = useRef({ scene, from: scene.x, at: 0 });
  const mind = useRef<Mind>({ awake: awakeFor(Math.random) }); // nextAct keeps it to what the hour allows
  const space = useRef(range);
  const away = useRef(false); // it is out for a duet, or on its way back

  const here = () => {
    const { scene: { x, move }, from, at } = now.current;
    return move ? from + (x - from) * Math.min(1, (performance.now() - at) / move) : x;
  };
  const show = (next: Scene) => {
    now.current = { scene: next, from: here(), at: performance.now() };
    setScene(next);
  };

  // A part that changed under it: it is put back inside, and what it was about to do elsewhere is dropped. One that is out
  // for a duet, or that walks to its part, finds its way back below.
  const [cut, setCut] = useState(0);
  const { left, right, roams } = range;
  useLayoutEffect(() => {
    space.current = { left, right, roams };
    const x = here();
    if (fits(space.current, now.current.scene) && fits(space.current, { x })) return;
    const { pose, face } = now.current.scene;
    if (stroll && !still && !hidden) away.current = true;
    if (!away.current) show({ pose, face, x: clampPet(space.current, x), move: 0 });
    setCut((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- here and show only read refs
  }, [left, right, roams]);

  useLayoutEffect(() => {
    let timer = 0;
    const run = (steps: Step[], then: () => void) => {
      if (!steps.length) return then();
      const [{ ms, ...next }, ...rest] = steps;
      show(next);
      timer = window.setTimeout(() => run(rest, then), ms);
    };
    const stop = () => {
      window.clearTimeout(timer);
      onRest(nth, undefined);
    };
    if (part && mood === "play" && !hidden) {
      away.current = true;
      if (part.some((step) => step.pose === "sleep")) mind.current = { awake: awakeFor(Math.random, hoursOf(clock())) };
      run([...part], () => {});
      return stop;
    }
    // called away in the middle of a duet, it runs home first; from where a button may be now, it is home at once
    const x = here();
    const back = away.current && !still && !hidden && x === clampPet(whole, x) ? (stroll ?? wayHome)(space.current, x) : [];
    const at = () => ({ x: clampPet(space.current, here()), face: now.current.scene.face });
    const home = () => {
      away.current = false;
    };
    if (mood !== "play") {
      run(back, () => {
        home();
        show({ pose: mood, ...at(), move: 0 });
      });
      return stop;
    }
    if (hidden) {
      if (now.current.scene.move || away.current) show({ pose: "idle", ...at(), move: 0 });
      home();
      return;
    }
    const first = (still ? 0 : START_MS) + nth * NEXT_MS;
    let steps: Step[] = [];
    const play = () => {
      if (!steps.length || !fits(space.current, steps[0])) {
        const hours = hoursOf(clock());
        if (still) steps = stillSteps(kind, at(), hours);
        else ({ steps, mind: mind.current } = nextAct(kind, mind.current, at(), space.current, Math.random, hours));
      }
      const [{ ms, ...next }, ...rest] = steps;
      steps = rest;
      show(next);
      timer = window.setTimeout(play, ms);
      // the idle moment that ends each act, or the night's sleep
      const asleep = next.pose === "sleep" && mind.current.asleep !== undefined;
      onRest(nth, !still && !rest.length && (asleep || next.pose === "idle") ? { x: next.x, face: next.face, sleepy: mind.current.awake <= SLEEPY, ...(asleep && { asleep }) } : undefined);
    };
    run(back, () => {
      home();
      if (!first) return play();
      // a page looked at again, or a header that changed, does not wake it at night
      const { pose } = now.current.scene;
      const sleeps = pose === "sleep" && mind.current.asleep !== undefined && hoursOf(clock()).part === "night";
      if (!sleeps) mind.current = { ...mind.current, asleep: undefined };
      show({ pose: sleeps ? pose : "idle", ...at(), move: 0 });
      timer = window.setTimeout(play, first);
    });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- here and show only read refs; a change of `whole` ends the part
  }, [kind, nth, mood, part, onRest, still, hidden, cut]);

  return scene;
}
