import { useId } from "react";
import { t } from "../../i18n";
import { setXiumiPetShown, useXiumiPetShown } from "../../lib/xiumi-pet";
import { Row, Switch } from "../settings/SettingsParts";
import { XiumiCat } from "./XiumiCat";
import "./xiumi-pet.css";

/** Settings › Appearance: the pet cat in the top right corner, this browser's own choice. */
export function XiumiPetRow() {
  const shown = useXiumiPetShown();
  const label = t("xiumi-pet.setting");
  const hintId = useId();
  return (
    <Row label={label} hint={t("xiumi-pet.setting_hint")} hintId={hintId} wrapHint wrapLabel anchor="xiumi-pet">
      {/* Settings has no header for the cat to sit on, so the row shows what the switch is about */}
      {shown && <XiumiCat pose="sit" still />}
      <Switch on={shown} onChange={setXiumiPetShown} label={label} describedBy={hintId} />
    </Row>
  );
}
