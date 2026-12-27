// The pet cat: what the main chat is doing, as a cat on the header in the page's top right corner, and the way back to it.
// A page too narrow to spare the room, or with no header there, shows none (use-pet-shelf.ts).
import { Component, type ReactNode } from "react";
import { t } from "../../i18n";
import { mainChatHref, onLinkClick } from "../../lib/router";
import { useMedia } from "../../lib/viewport";
import { useXiumiPetShown } from "../../lib/xiumi-pet";
import { REDUCE } from "../../ui/stream/motion";
import { usePetPose } from "./use-pet-pose";
import { usePetShelf } from "./use-pet-shelf";
import { XiumiCat } from "./XiumiCat";
import "./xiumi-pet.css";

function Pet({ height }: { height: number }) {
  const pose = usePetPose();
  const still = useMedia(REDUCE);
  const label = t(`xiumi-pet.${pose}`);
  return (
    <a href={mainChatHref()} onClick={(e) => onLinkClick(e, { name: "persona" })} className="xiumi-pet" style={{ height }} aria-label={label} title={label}>
      <XiumiCat pose={pose} still={still} />
    </a>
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
  const { probe, height } = usePetShelf();
  return (
    <>
      <span ref={probe} hidden />
      {height > 0 && <Pet height={height} />}
    </>
  );
}

export function XiumiPet() {
  const shown = useXiumiPetShown();
  return shown ? <PetBoundary><ShownPet /></PetBoundary> : null;
}
