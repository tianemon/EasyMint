export const inputEditActions = ["undo", "redo", "cut", "copy", "paste", "selectAll"] as const;
export type InputEditAction = (typeof inputEditActions)[number];
export interface InputEditMenuRequest {
  id: string;
  x: number;
  y: number;
  items: Record<InputEditAction, boolean>;
}
