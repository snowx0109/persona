import { useId, useRef } from "react";
import { t } from "../../i18n";
import { chosenPets, PETS, setXiumiPetShown, togglePet, useChosenPets, useXiumiPetShown, type PetId } from "../../lib/xiumi-pet";
import { Row, Switch } from "../settings/SettingsParts";
import { PetFace } from "./PetFigure";
import "./xiumi-pet.css";

/** Settings › Appearance: the pets on the page's header and which of them, this browser's own choice. */
export function XiumiPetRow() {
  const shown = useXiumiPetShown();
  const chosen = useChosenPets();
  const label = t("xiumi-pet.setting");
  const hintId = useId();
  const box = useRef<HTMLDivElement>(null);
  const toggle = (pet: PetId) => {
    // the last one turns them all off and takes these buttons away: the focus goes to the switch that brings them back
    const last = chosenPets().length === 1 && chosenPets()[0] === pet;
    togglePet(pet);
    if (last) box.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
  };
  return (
    <div ref={box}>
      <Row label={label} hint={t("xiumi-pet.setting_hint")} hintId={hintId} wrapHint wrapLabel anchor="xiumi-pet">
        <Switch on={shown} onChange={setXiumiPetShown} label={label} describedBy={hintId} />
      </Row>
      {shown && (
        <div role="group" aria-label={t("xiumi-pet.which")} className="flex flex-wrap gap-2 px-4 pb-3">
          {PETS.map((pet) => (
            <button key={pet} type="button" aria-pressed={chosen.includes(pet)} onClick={() => toggle(pet)} className="sv2-theme-btn xiumi-choice">
              <PetFace pet={pet} />
              {t(`xiumi-pet.name_${pet}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
