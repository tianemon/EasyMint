/** Older desktop hosts already provide these two session-scoped commands.
 * Wait for the model change before requesting a thinking level for that model. */
export async function applyProjectModelChoice(
  choice: { current: string; model: string; thinking?: string },
  apply: { model: (model: string) => Promise<void>; thinking: (level: string) => Promise<void> },
): Promise<void> {
  if (choice.current !== choice.model) await apply.model(choice.model);
  if (choice.thinking !== undefined) await apply.thinking(choice.thinking);
}
