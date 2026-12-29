import type { PetId } from "../../lib/xiumi-pet";
import { GUAIGUAI } from "./guaiguai-drawings";
import { NAIXI } from "./naixi-drawings";
import type { AnyLook } from "./pet-drawings";
import { XIUMI } from "./xiumi-drawings";
import { XUELI } from "./xueli-drawings";

export const LOOKS: Record<PetId, AnyLook> = { xiumi: XIUMI, guaiguai: GUAIGUAI, xueli: XUELI, naixi: NAIXI };
