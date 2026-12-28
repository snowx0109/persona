// The pet cat: what the main chat is doing, as a cat on the page's header, and the way back to it. It has the free space
// between the title and the buttons to itself, or a place in the corner where that is too narrow; a page with no room, or
// with no header there, shows none (use-pet-shelf.ts).
import { Component, useSyncExternalStore, type ReactNode } from "react";
import { t } from "../../i18n";
import { mainChatHref, onLinkClick } from "../../lib/router";
import { useMedia } from "../../lib/viewport";
import { useXiumiPetShown } from "../../lib/xiumi-pet";
import { REDUCE } from "../../ui/stream/motion";
import { YarnBall } from "./PetToys";
import { usePetMood } from "./use-pet-mood";
import { usePetPlay } from "./use-pet-play";
import { usePetShelf, type PetShelf } from "./use-pet-shelf";
import { XiumiCat } from "./XiumiCat";
import "./xiumi-pet.css";

const onVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const usePageHidden = () => useSyncExternalStore(onVisibility, () => document.hidden, () => false);

function Pet({ height, range }: PetShelf) {
  const hidden = usePageHidden();
  const { mood, waiting } = usePetMood(hidden);
  const still = useMedia(REDUCE);
  const { pose, face, x, move, ball } = usePetPlay({ mood, range, still, hidden });
  const label = t(`xiumi-pet.${mood !== "play" ? mood : waiting ? "wait" : pose === "sleep" ? "sleep" : "play"}`);
  return (
    <div className="xiumi-stage" style={{ height }} data-paused={hidden || undefined}>
      <a href={mainChatHref()} onClick={(e) => onLinkClick(e, { name: "persona" })} className="xiumi-pet" aria-label={label} title={label}
        style={{ transform: `translateX(${x}px)`, transition: move ? `transform ${move}ms ${pose === "walk" ? "linear" : "ease-out"}` : "none" }}>
        <span className="xiumi-turn" data-face={face}><XiumiCat pose={pose} still={still} /></span>
        {waiting && mood !== "sit" && <span aria-hidden className="xiumi-dot" />}
      </a>
      {ball && <YarnBall ball={ball} />}
    </div>
  );
}

/** A cat that fails is gone; the page it is on stays. */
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

function ShownPet() {
  const { probe, shelf } = usePetShelf();
  return (
    <>
      <span ref={probe} hidden />
      {shelf && <Pet {...shelf} />}
    </>
  );
}

export function XiumiPet() {
  const shown = useXiumiPetShown();
  return shown ? <PetBoundary><ShownPet /></PetBoundary> : null;
}
