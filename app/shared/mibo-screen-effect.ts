import type {Point} from "./mibo-file-throw";

export type ScreenPetCue={kind:"fracture"|"tap"|"tear";origin:Point;delay:number};
export type ScreenPetEffect={kind:ScreenPetCue["kind"];origin:Point;start:number};
export const screenPetLife={fracture:2950,tap:1530,tear:670} as const;
export const screenPetContact={fracture:.53,tap:.17,tear:.377} as const;
