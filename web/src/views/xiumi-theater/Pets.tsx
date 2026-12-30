// The pets at home in the loft: the ones of the page's header (views/xiumi), with the same drawings, toys, acts, duets and
// hours, on the loft's own floors (floor.ts). Their engine plans on a line; this puts each step at its place in the
// picture. Only transforms move, as on the header, and nothing here draws the theater around it again.
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { t } from "../../i18n";
import { useMedia } from "../../lib/viewport";
import { PET_KIND, useChosenPets, useXiumiPetShown, type PetId, type PetMood } from "../../lib/xiumi-pet";
import { REDUCE } from "../../ui/stream/motion";
import type { Rest } from "../xiumi/pet-duets";
import { clock, hoursOf, type Clock, type Part as DayPart } from "../xiumi/pet-hours";
import { BALL, between, other, PET, type PetRange } from "../xiumi/pet-play";
import { PetFigure } from "../xiumi/PetFigure";
import { PetBall, PetBubble } from "../xiumi/PetToys";
import { usePetDirector, type Part } from "../xiumi/use-pet-director";
import { useLate, usePetMood } from "../xiumi/use-pet-mood";
import { usePetPlay, type Scene } from "../xiumi/use-pet-play";
import { usePageHidden } from "../xiumi/XiumiPet";
import "../xiumi/xiumi-pet.css";
import { along, bends, crossing, duetOff, foot, HOUSE, LAYER, PROPS, rooms, spot, type Stand } from "./floor";
import { change, firstRoster, settle, type Roster } from "./roster";

const LATE_MS = 240; // each pet notices what the main chat does that much after the one before it
const HALF = PET / 2;
const STEP = 0.6; // % sideways a walk must cover to say which way it goes
const NEAR = 24; // px; after a longer walk a pet is also elsewhere across the floor
const SHIFT_MS = 320; // a step back or forward that comes without a walk
const CARESS_MS = 1900;
/** How long everyone stays in its part of the house, in ms by day, and how many times longer in the slow hours. */
const STAY_MS = [35_000, 75_000] as const;
const LONGER: Partial<Record<DayPart, number>> = { day: 1, dawn: 2, dusk: 2 };

const depth = (y: number) => Math.round(y * 10);
/** A pet further back is a little smaller. */
const size = (y: number) => 0.9 + 0.1 * Math.min(1, Math.max(0, (y - 40) / 48));
const place = ({ x, y }: { x: number; y: number }) => `translate(${((x / 100) * LAYER.width).toFixed(1)}px, ${((y / 100) * LAYER.height).toFixed(1)}px)`;

/** Puts a pet, its ball and its bubble at their places for each of its scenes. `meet`: where on the way the two of a duet
 *  come together. `quiet`: it is put there at once, and what still moves it ends. */
function usePlaces(scene: Scene, meet: number | undefined, quiet: boolean) {
  const [body, turn, ball, bubble] = [useRef<HTMLSpanElement>(null), useRef<HTMLSpanElement>(null), useRef<HTMLSpanElement>(null), useRef<HTMLSpanElement>(null)];
  const [first] = useState((): Stand => ({ s: scene.x + HALF, off: between(Math.random, -1, 1) * spot(scene.x + HALF).free }));
  const way = useRef({ from: first, to: first, since: 0, ms: 0 });
  const at = useCallback((): Stand => {
    const { from, to, since, ms } = way.current;
    const done = ms ? Math.min(1, (performance.now() - since) / ms) : 1;
    return { s: from.s + (to.s - from.s) * done, off: from.off + (to.off - from.off) * done };
  }, []);
  useLayoutEffect(() => {
    const from = at();
    const s = scene.x + HALF;
    const { free } = spot(s);
    const walks = scene.move > 0 && scene.pose === "walk";
    const wanders = walks && !scene.ball && Math.abs(s - from.s) > NEAR;
    const off = meet !== undefined ? duetOff(from, s, meet) : wanders ? between(Math.random, -free, free) : Math.max(-free, Math.min(free, way.current.to.off));
    const to = { s, off };
    const [start, end] = [foot(from), foot(to)];
    const ms = quiet ? 0 : (s !== from.s && scene.move) || (Math.abs(end.y - start.y) > STEP ? SHIFT_MS : 0);
    way.current = { from, to, since: performance.now(), ms };
    if (turn.current) {
      const across = end.x - start.x;
      const forth = along(s);
      turn.current.dataset.face = walks && Math.abs(across) > STEP ? (across < 0 ? "left" : "right") : scene.face === "right" ? forth : other(forth);
    }
    if (ball.current && scene.ball) {
      const lies = foot({ s: scene.ball.x + BALL / 2, off });
      ball.current.style.transform = place(lies);
      ball.current.style.zIndex = String(depth(lies.y) + 1);
    }
    if (bubble.current && scene.bubble) bubble.current.style.transform = place(foot({ s: scene.bubble.x, off }));
    const el = body.current;
    if (!el) return;
    const [z0, z1] = [depth(start.y), depth(end.y)];
    el.style.transform = `${place(end)} scale(${size(end.y).toFixed(3)})`;
    el.style.zIndex = String(z1);
    if (!ms || typeof el.animate !== "function") return;
    const walk = { duration: ms, easing: walks ? "linear" : "ease-out" };
    const moves = [el.animate(bends(from.s, s).map((bend) => {
      const on = foot({ s: bend.s, off: from.off + (off - from.off) * bend.at });
      return { offset: bend.at, transform: `${place(on)} scale(${size(on.y).toFixed(3)})` };
    }), walk)];
    // its place among what stands on the floor changes on the way only where it passes some of that
    if (PROPS.some(({ foot }) => (depth(foot) - z0) * (depth(foot) - z1) < 0)) moves.push(el.animate([{ zIndex: z0 }, { zIndex: z1 }], walk));
    return () => moves.forEach((move) => move.cancel());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the place of a duet is for its own scenes, which come after it
  }, [scene, at, quiet]);
  return { body, turn, ball, bubble, at };
}

interface PetProps {
  pet: PetId;
  nth: number;
  range: PetRange;
  part: Part | undefined;
  meet: number | undefined;
  onRest: (nth: number, at: Rest | undefined) => void;
  mood: PetMood;
  still: boolean;
  hidden: boolean;
  now: Clock;
}

const Pet = memo(function Pet({ pet, nth, range, part, meet, onRest, mood: main, still, hidden, now }: PetProps) {
  const kind = PET_KIND[pet];
  const mood = useLate(main, hidden ? 0 : nth * LATE_MS);
  const [caress, setCaress] = useState<{ part?: Part }>();
  const scene = usePetPlay({ kind, nth, mood, range, whole: HOUSE, part: part ?? caress?.part, onRest, still, hidden, now, stroll: crossing });
  const { body, turn, ball, bubble, at } = usePlaces(scene, part && meet, still || hidden);
  useLayoutEffect(() => {
    if (!caress) return;
    const timer = window.setTimeout(() => setCaress(undefined), CARESS_MS);
    return () => window.clearTimeout(timer);
  }, [caress]);
  /** Petted, it is pleased where it stands; one that sleeps sleeps on, and one with another goes on with that. */
  const stroke = () => {
    const busy = part || scene.pose === "sleep" || scene.pose === "nap";
    setCaress(busy ? {} : { part: [{ pose: kind === "dog" ? "wave" : "greet", face: scene.face, x: at().s - HALF, move: 0, ms: CARESS_MS }] });
  };
  const name = t(`xiumi-pet.name_${pet}`);
  return (
    <>
      <span ref={body} className="xth-pet" data-pet-name={pet} style={{ "--pet-phase": `${nth * -370}ms` } as CSSProperties}>
        {/* a picture one can stroke, and no button: a dialog keeps the keyboard among all the buttons in it */}
        <span role="img" className="xth-body" aria-label={name} title={name} onClick={stroke}>
          <span ref={turn} className="xiumi-turn"><PetFigure pet={pet} pose={scene.pose} still={still} /></span>
        </span>
        {caress && <PetBubble bubble={{ x: 0, kind: "heart" }} />}
      </span>
      {scene.ball && <span ref={ball} className="xth-toy"><PetBall ball={{ x: -BALL / 2, spin: scene.ball.spin }} kind={kind} /></span>}
      {scene.bubble && <span ref={bubble} className="xth-toy xth-over"><PetBubble bubble={{ x: 0, kind: scene.bubble.kind }} /></span>}
    </>
  );
});

/** Who lives where, and the moment two that rest trade places or one takes the stairs. */
function useRoster(chosen: readonly PetId[], open: boolean, now: Clock) {
  const [kept, setRoster] = useState<Roster>(() => firstRoster(chosen, Math.random));
  const roster = useMemo(() => settle(kept, chosen), [kept, chosen]);
  const ranges = useMemo(() => rooms(roster.order.length, roster.up), [roster]);
  const down = roster.up ? roster.order.length - 1 : roster.order.length;
  const below = useMemo(() => ({ pets: roster.order.slice(0, down), ranges: ranges.slice(0, down) }), [roster, ranges, down]);
  // pets of two floors do not meet: the line between them is on the stairs
  const { parts, rest: together } = usePetDirector({ ...below, open, now });

  const rests = useRef<(Rest | undefined)[]>([]);
  const due = useRef({ since: performance.now(), ms: between(Math.random, ...STAY_MS) });
  const live = useRef({ roster, down, open, parts, now });
  useLayoutEffect(() => {
    live.current = { roster, down, open, parts, now };
  });
  const rest = useCallback((nth: number, at: Rest | undefined) => {
    const { roster, down, open, parts, now } = live.current;
    rests.current[nth] = at;
    const longer = LONGER[hoursOf(now()).part];
    const { since, ms } = due.current;
    if (at && !at.asleep && open && !parts && longer && performance.now() - since >= ms * longer) {
      const next = change(roster, nth, (other) => Boolean(rests.current[other]) && !rests.current[other]?.asleep, Math.random);
      if (next) {
        due.current = { since: performance.now(), ms: between(Math.random, ...STAY_MS) };
        rests.current = [];
        setRoster(next);
        return;
      }
    }
    if (nth < down) together(nth, at);
  }, [together]);
  return { roster, ranges, parts, rest };
}

/** Where on the way two neighbours meet, for a duet under way. */
function meeting(parts: readonly (Part | undefined)[] | undefined, ranges: readonly PetRange[]): number | undefined {
  const left = parts?.findIndex(Boolean) ?? -1;
  return left < 0 || !ranges[left + 1] ? undefined : (ranges[left].right + ranges[left + 1].left) / 2;
}

function Household({ chosen, paused, now }: { chosen: readonly PetId[]; paused: boolean; now: Clock }) {
  const hidden = usePageHidden() || paused;
  const { mood } = usePetMood(hidden);
  const still = useMedia(REDUCE);
  const { roster, ranges, parts, rest } = useRoster(chosen, mood === "play" && !still && !hidden, now);
  const meet = meeting(parts, ranges);
  // drawn in one order whoever lives where, so that none is taken out of the page and loses what it was doing
  return chosen.map((pet) => {
    const nth = roster.order.indexOf(pet);
    return <Pet key={pet} pet={pet} nth={nth} range={ranges[nth]} part={parts?.[nth]} meet={meet} onRest={rest} mood={mood} still={still} hidden={hidden} now={now} />;
  });
}

/** `width`: the picture's, in px. `paused`: something else covers the loft. `picture`: the room, for what stands in front
 *  of a pet. `now` tells the hour they live by (pet-hours.ts). */
export function Pets({ width, picture, paused, now = clock }: { width: number; picture: string; paused: boolean; now?: Clock }) {
  const shown = useXiumiPetShown();
  const chosen = useChosenPets();
  const hidden = usePageHidden() || paused;
  if (!shown || !width) return null;
  return (
    <div className="xth-pets xiumi-stage" data-testid="xiumi-theater-pets" data-paused={hidden || undefined}
      style={{ width: LAYER.width, height: LAYER.height, transform: `scale(${width / LAYER.width})` }}>
      {PROPS.map(({ name, foot, outline }) => (
        <img key={name} src={picture} alt="" aria-hidden draggable={false} className="xth-prop" style={{ zIndex: depth(foot), clipPath: `polygon(${outline})` }} />
      ))}
      <Household chosen={chosen} paused={paused} now={now} />
    </div>
  );
}
