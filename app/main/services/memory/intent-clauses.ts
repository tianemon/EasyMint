/** Cross-project transcript access requires an actual target from the user, not an
 * operation verb, a generated question, or a wildcard inferred from free text. */
type ProjectRef = { id: string; name: string; path: string };
export function projectConsent(user: string, target: ProjectRef, projects: readonly ProjectRef[]): boolean {
  const input = user.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|^\s*>[^\n]*/gmu, " ");
  const uniqueName = projects.filter(p => p.name === target.name).length === 1;
  return [target.id, target.path, ...(uniqueName ? [target.name] : [])].some(value => {
    if (!value?.trim()) return false;
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-zA-Z0-9_./\\\\-])${literal}(?![a-zA-Z0-9_./\\\\-])`, "u").test(input);
  });
}
