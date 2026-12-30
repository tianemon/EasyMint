import type { CardNode, ProjectCard } from "./project-plugins";

export function selectedFields(card: ProjectCard, button: CardNode) {
  const fields = new Set(button.fields ?? []);
  const selection = Object.create(null) as ProjectCard["values"];
  const refs = Object.create(null) as Record<string, string>;
  const visit = (node: CardNode) => {
    if (node.id && fields.has(node.id) && (node.type === "input" || node.type === "checklist")) {
      selection[node.id] = card.values[node.id] ?? (node.type === "input" ? "" : []);
      if (node.dataRef) refs[node.id] = node.dataRef;
    }
    node.children?.forEach(visit);
  };
  visit(card.root);
  return { selection, ...(Object.keys(refs).length ? { refs } : {}) };
}

export function cardSubmission(card: ProjectCard, path: number[]) {
  if (card.stale) throw Error("卡片已失效，请刷新");
  let button: CardNode | undefined = card.root;
  for (const index of path) button = button?.children?.[index];
  if (!button || button.type !== "button" || button.action !== "submit") throw Error("无效的提交按钮");
  return (
    button.title +
    "\n" +
    JSON.stringify({ uiId: card.uiId, revision: card.revision, ...selectedFields(card, button) })
  );
}
