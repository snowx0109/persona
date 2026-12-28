import { useLayoutEffect, useRef, useState } from "react";
import type { PetMood } from "../../lib/xiumi-pet";
import { awakeFor, CAT, clampCat, fits, nextAct, stillSteps, type Mind, type PetRange, type Step } from "./pet-play";

/** The cat as it is drawn now: a step, and whether the cat walks to its place (`move`) or is there at once. */
export type Scene = Omit<Step, "ms">;

interface Options {
  mood: PetMood;
  range: PetRange;
  /** It moves nowhere and only changes its pose. */
  still: boolean;
  /** Nobody sees it: nothing goes on until they do. */
  hidden: boolean;
}

const START_MS = 1200; // it sits a moment before it starts to play

/** Carries the cat's acts out while it plays, and holds it where it is for everything else. */
export function usePetPlay({ mood, range, still, hidden }: Options): Scene {
  const [scene, setScene] = useState<Scene>(() => ({ pose: mood === "play" ? "idle" : mood, face: "left", x: range.right - CAT, move: 0 }));
  const now = useRef({ scene, from: scene.x, at: 0 });
  const mind = useRef<Mind>({ awake: awakeFor(Math.random) });
  const space = useRef(range);

  const here = () => {
    const { scene: { x, move }, from, at } = now.current;
    return move ? from + (x - from) * Math.min(1, (performance.now() - at) / move) : x;
  };
  const show = (next: Scene) => {
    now.current = { scene: next, from: here(), at: performance.now() };
    setScene(next);
  };

  // A header that changed under it: it is put back inside, and what it was about to do elsewhere is dropped.
  const [cut, setCut] = useState(0);
  const { left, right, roams } = range;
  useLayoutEffect(() => {
    space.current = { left, right, roams };
    const x = here();
    if (fits(space.current, now.current.scene) && fits(space.current, { x })) return;
    const { pose, face } = now.current.scene;
    show({ pose, face, x: clampCat(space.current, x), move: 0 });
    setCut((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- here and show only read refs
  }, [left, right, roams]);

  useLayoutEffect(() => {
    const at = () => ({ x: clampCat(space.current, here()), face: now.current.scene.face });
    if (mood !== "play") {
      show({ pose: mood, ...at(), move: 0 });
      return;
    }
    if (hidden) {
      if (now.current.scene.move) show({ pose: "idle", ...at(), move: 0 });
      return;
    }
    let timer = 0;
    let steps: Step[] = still ? [] : [{ pose: "idle", ...at(), move: 0, ms: START_MS }];
    const play = () => {
      if (!steps.length || !fits(space.current, steps[0])) {
        if (still) steps = stillSteps(at());
        else ({ steps, mind: mind.current } = nextAct(mind.current, at(), space.current, Math.random));
      }
      const [{ ms, ...next }, ...rest] = steps;
      steps = rest;
      show(next);
      timer = window.setTimeout(play, ms);
    };
    play();
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- here and show only read refs
  }, [mood, still, hidden, cut]);

  return scene;
}
