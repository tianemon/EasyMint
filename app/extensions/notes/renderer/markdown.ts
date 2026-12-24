import type { RichNode } from "@shared/paper/model";

export function markdown(root: RichNode, files: Map<string, string>): string {
  function render(node: RichNode, depth: number, index = 0, parent = ""): string {
    const children = node.content ?? [];
    const nested = ["listItem", "taskItem"].includes(node.type);
    const inside = children.map((child, i) => render(child, depth + Number(nested), i, node.type));
    const text = inside.join("");
    switch (node.type) {
      case "doc":
        return inside.join("\n\n");
      case "heading":
        return "#".repeat(Number(node.attrs?.level ?? 1)) + " " + text;
      case "text":
        return (node.marks ?? []).reduce((s, mark) => {
          if (mark.type === "link") return "[" + s + "](" + mark.attrs?.href + ")";
          const sep =
            ({ bold: "**", italic: "_", strike: "~~", code: "`" } as Record<string, string>)[mark.type] ?? "";
          return sep + s + sep;
        }, node.text ?? "");
      case "hardBreak":
        return "  \n";
      case "horizontalRule":
        return "---";
      case "blockquote":
        return inside
          .join("\n\n")
          .split("\n")
          .map((line) => "> " + line)
          .join("\n");
      case "codeBlock":
        return "```" + (node.attrs?.language ?? "") + "\n" + text + "\n```";
      case "orderedList":
      case "bulletList":
      case "taskList":
        return inside.join("\n");
      case "listItem":
      case "taskItem": {
        const marker =
          node.type === "taskItem"
            ? node.attrs?.checked
              ? "- [x] "
              : "- [ ] "
            : parent === "orderedList"
              ? index + 1 + ". "
              : "- ";
        return "  ".repeat(depth) + marker + inside.join("\n");
      }
      case "image":
      case "attachment":
        return (
          (node.type === "image" ? "!" : "") +
          "[" +
          node.attrs?.name +
          "](" +
          encodeURI(files.get(String(node.attrs?.assetId)) ?? "") +
          ")"
        );
      default:
        return text;
    }
  }
  return render(root, 0) + "\n";
}
