// The pets: what the main chat is doing, as cats and dogs on the page's header, and the way back to it. Each has a part of
// the free space between the title and the buttons to itself; where that is too narrow for all of them the last ones stay
// away, down to one in the corner, and a page with no room, or with no header there, shows none (use-pet-shelf.ts). Now
// and then two neighbours meet at the line between them (use-pet-director.ts).
import { Component, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { t } from "../../i18n";
import { mainChatHref, onLinkClick } from "../../lib/router";
import { useMedia } from "../../lib/viewport";
import { PET_KIND, useChosenPets, useXiumiPetInHeader, useXiumiPetShown, type PetId, type PetMood } from "../../lib/xiumi-pet";
import { REDUCE } from "../../ui/stream/motion";
import { clock, type Clock } from "./pet-hours";
import { lanes, type PetRange } from "./pet-play";
import { PetFigure } from "./PetFigure";
import type { Rest } from "./pet-duets";
import { PetBall, PetBubble } from "./PetToys";
import { useLate, usePetMood } from "./use-pet-mood";
import { usePetDirector, type Part } from "./use-pet-director";
import { usePetPlay } from "./use-pet-play";
import { usePetShelf, type PetShelf } from "./use-pet-shelf";
import "./xiumi-pet.css";

const LATE_MS = 240; // each pet notices what the main chat does that much after the one before it

const onVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
/** Whether the page is in the background, where nothing of it is seen. The theater's pets take it from here, so that both
 *  share this chunk and the first screen names no other. */
export const usePageHidden = () => useSyncExternalStore(onVisibility, () => document.hidden, () => false);

interface PetProps {
  pet: PetId;
  /** Its place among the pets shown. */
  nth: number;
  range: PetRange;
  whole: PetRange;
  part: Part | undefined;
  onRest: (nth: number, at: Rest | undefined) => void;
  mood: PetMood;
  waiting: boolean;
  still: boolean;
  hidden: boolean;
  now: Clock;
}

function Pet({ pet, nth, range, whole, part, onRest, mood: main, waiting, still, hidden, now }: PetProps) {
  const kind = PET_KIND[pet];
  const mood = useLate(main, hidden ? 0 : nth * LATE_MS);
  const { pose, face, x, move, ball, bubble } = usePetPlay({ kind, nth, mood, range, whole, part, onRest, still, hidden, now });
  const doing = mood !== "play" ? mood : waiting ? "wait" : pose === "sleep" ? "sleep" : "play";
  const label = t(`xiumi-pet.${doing}`, { name: t(`xiumi-pet.name_${pet}`) });
  return (
    <>
      <a href={mainChatHref()} onClick={(e) => onLinkClick(e, { name: "persona" })} className="xiumi-pet" aria-label={label} title={label}
        style={{ transform: `translateX(${x}px)`, transition: move ? `transform ${move}ms ${pose === "walk" ? "linear" : "ease-out"}` : "none", "--pet-phase": `${nth * -370}ms` } as CSSProperties}>
        <span className="xiumi-turn" data-face={face}><PetFigure pet={pet} pose={pose} still={still} /></span>
        {/* one dot says it for all of them */}
        {nth === 0 && waiting && mood !== "sit" && <span aria-hidden className="xiumi-dot" />}
      </a>
      {ball && <PetBall ball={ball} kind={kind} />}
      {bubble && <PetBubble bubble={bubble} />}
    </>
  );
}

function Pets({ height, range, now }: PetShelf & { now: Clock }) {
  const hidden = usePageHidden();
  const { mood, waiting } = usePetMood(hidden);
  const still = useMedia(REDUCE);
  const chosen = useChosenPets();
  const ranges = lanes(range, chosen.length);
  const { parts, rest } = usePetDirector({ pets: chosen, ranges, open: mood === "play" && !still && !hidden, now });
  return (
    <div className="xiumi-stage" style={{ height }} data-paused={hidden || undefined}>
      {ranges.map((lane, nth) => (
        <Pet key={chosen[nth]} pet={chosen[nth]} nth={nth} range={lane} whole={range} part={parts?.[nth]} onRest={rest} mood={mood} waiting={waiting} still={still} hidden={hidden} now={now} />
      ))}
    </div>
  );
}

/** Pets that fail are gone; the page they are on stays. */
class PetBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("the pet failed", error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function ShownPet({ now }: { now: Clock }) {
  const { probe, shelf } = usePetShelf();
  return (
    <>
      <span ref={probe} hidden />
      {shelf && <Pets {...shelf} now={now} />}
    </>
  );
}

/** `now` tells the hour they live by (pet-hours.ts). They live in the dispatch theater (views/xiumi-theater) and come to
 *  the header only when asked to. */
export function XiumiPet({ now = clock }: { now?: Clock }) {
  const shown = useXiumiPetShown();
  const here = useXiumiPetInHeader();
  return shown && here ? <PetBoundary><ShownPet now={now} /></PetBoundary> : null;
}
