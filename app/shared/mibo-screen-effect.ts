import type {Point} from "./mibo-file-throw";

export type ScreenPetCue={kind:"fracture"|"tap"|"tear";origin:Point;delay:number;radius?:number};
export type ScreenPetEffect={kind:ScreenPetCue["kind"];origin:Point;radius?:number;start:number};
export const screenPetLife={fracture:2950,tap:1530,tear:670} as const;
export const secondPalmContact=.28;
export const screenPetContact={fracture:.53,tap:.17,tear:.377} as const;
