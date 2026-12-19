export const interactionHabits=["brief","own_mistakes","listen","playful","quiet"] as const;
export type InteractionHabit=typeof interactionHabits[number];
export interface InteractionSettings {
  characters?:import("./mibo-character").Characters;
  habits:InteractionHabit[];
  privateName:string;
}
export interface InteractionSnapshot {
  /** Storage key of the selected personality; independent from the visual style. */
  personalitySource?:import("./mibo-pet").PetAvatar;
  unavailable:import("./mibo-pet").PetAvatar[];
  bases:Record<import("./mibo-pet").PetAvatar,string>;
  revision:string;
  settings:InteractionSettings;
  canUndo:boolean;
}
export type InteractionEdit={revision:string}&(
  {action:"save";settings:InteractionSettings}|
  {action:"undo"|"reset"}
);

export interface InteractionPreview {
  avatar:import("./mibo-pet").PetAvatar;
  settings:InteractionSettings;
  text:string;
}

export const refinementFields=["description","values","nature","relation","speech","emotion","rapport"] as const;
export type RefinementField=typeof refinementFields[number];
export interface InteractionRefinement {
  mode:"refine";
  convert?:boolean;
  field:RefinementField;
  text:string;
  traits:string[];
  limit:number;
  locale:string;
}
