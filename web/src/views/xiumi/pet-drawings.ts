// What a pet's drawings are made of. A drawing is 64 × 48 with the ground at 46; a pet's head is the same one in all of
// them, around its own middle. Each shape is the class that colors it (xiumi-pet.css, `xiumi-<name>`) and its outline, back
// to front.
import type { PetKind, PetPose, PosesOf, SharedPose } from "../../lib/xiumi-pet";

export type Shape = readonly [color: string, d: string];

/** A leg, a picture of its own that turns at `root`; `at` is how the pose holds it. */
export interface Limb {
  root: string;
  shapes: readonly Shape[];
  at?: string;
}

export interface Drawing {
  /** Under the body and moved by itself; `root` is where it turns, as parts of the drawing. */
  tail: readonly Shape[];
  root: string;
  /** Between the tail and the body. */
  legs?: readonly Limb[];
  body: readonly Shape[];
  /** Over everything. */
  paw?: Limb;
  head: { x: number; y: number; tilt: number; size: number; eyes: "closed" | "open" | "wide" };
}

/** Both eyes: how far each is from the middle of them and below that of the head, and the sizes of what is in it. */
export interface Eyes {
  /** Where the middle of them is on a head turned to the side. */
  mid?: number;
  x: number;
  y: number;
  r: number;
  pupil: number;
  glint: number;
}

export interface PetLook<Kind extends PetKind> {
  head: readonly Shape[];
  eyes: Eyes;
  poses: Record<PosesOf[Kind], Drawing>;
}

/** Any pet's look: the poses of the other kind are missing. */
export interface AnyLook extends Pick<PetLook<PetKind>, "head" | "eyes"> {
  poses: Record<SharedPose, Drawing> & Partial<Record<PetPose, Drawing>>;
}

/** How the four legs of a walk are held in the middle of a leap. */
export const LEAP = ["rotate(48deg)", "rotate(-38deg)", "rotate(55deg)", "rotate(-45deg)"] as const;
