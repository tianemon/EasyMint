import type {PetPerformance} from "../../shared/mibo-pet";
import {petPerformance} from "../../shared/mibo-pet-packs";
import {maskSecrets} from "../utils/secret-mask";
export {petPerformance,petBubble,timingFields} from "../../shared/mibo-pet-packs";
export {loadPetMount,petPackName,type PetMount} from "./mibo-pet-packs";

export function cleanPerformance(raw:unknown):PetPerformance {
  const value=petPerformance.parse(raw);
  return value.bubble?{...value,bubble:maskSecrets(value.bubble).replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,48)||"…"}:value;
}
