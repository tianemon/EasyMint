import { parseMermaid, renderMermaidSVG } from "beautiful-mermaid";

interface DiagramPoint {
  x: number;
  y: number;
}

function roundedEdgePath(pointsAttribute: string, arrowStart: boolean, arrowEnd: boolean): string | undefined {
  const points = pointsAttribute.trim().split(/\s+/).map((pair) => {
    const values = pair.split(",");
    return values.length === 2 ? { x: Number(values[0]), y: Number(values[1]) } : undefined;
  });
  if (points.length < 2 || points.some((point) => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)))
    return undefined;

  const vertices = points as DiagramPoint[];
  const distance = (a: DiagramPoint, b: DiagramPoint) => Math.hypot(b.x - a.x, b.y - a.y);
  const moveToward = (from: DiagramPoint, to: DiagramPoint, amount: number): DiagramPoint => {
    const length = distance(from, to);
    if (!length) return from;
    const ratio = amount / length;
    return { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio };
  };

  // Leave a little room between an open arrowhead and the node it points to.
  if (arrowStart) {
    const start = vertices[0]!;
    const next = vertices[1]!;
    vertices[0] = moveToward(start, next, Math.min(5, distance(start, next) / 4));
  }
  if (arrowEnd) {
    const last = vertices.length - 1;
    const end = vertices[last]!;
    const previous = vertices[last - 1]!;
    vertices[last] = moveToward(end, previous, Math.min(5, distance(end, previous) / 4));
  }

  const pointText = (point: DiagramPoint) => `${Number(point.x.toFixed(2))} ${Number(point.y.toFixed(2))}`;
  const commands = [`M ${pointText(vertices[0]!)}`];
  for (let index = 1; index < vertices.length - 1; index++) {
    const previous = vertices[index - 1]!;
    const corner = vertices[index]!;
    const next = vertices[index + 1]!;
    const incoming = distance(previous, corner);
    const outgoing = distance(corner, next);
    const cross = (corner.x - previous.x) * (next.y - corner.y) - (corner.y - previous.y) * (next.x - corner.x);
    const radius = Math.min(8, incoming / 2, outgoing / 2);
    if (radius < 0.01 || Math.abs(cross) < 0.01) {
      commands.push(`L ${pointText(corner)}`);
      continue;
    }
    commands.push(`L ${pointText(moveToward(corner, previous, radius))}`);
    commands.push(`Q ${pointText(corner)} ${pointText(moveToward(corner, next, radius))}`);
  }
  commands.push(`L ${pointText(vertices.at(-1)!)}`);
  return commands.join(" ");
}

function styleFlowchart(svg: string): string {
  return svg
    .replace(
      /(<g class="node"[^>]*\bdata-shape="(?:rectangle|rounded)"[^>]*>\s*<rect\b[^>]*?)\brx="[^"]+"\s+ry="[^"]+"/g,
      '$1rx="10" ry="10"',
    )
    .replace(
      /(<g class="edge-label"[^>]*>\s*<rect\b[^>]*?)\brx="[^"]+"\s+ry="[^"]+"([^>]*?)stroke="var\(--_inner-stroke\)"/g,
      '$1rx="15" ry="15"$2stroke="var(--_node-stroke)"',
    )
    .replace(
      /(<marker id="(arrowhead(?:-start)?)"[^>]*>\s*)<polygon points="([^"]+)"[^>]*\/>/g,
      (_element, marker: string, id: string, points: string) => {
        const opening = marker.replace(/\brefX="[^"]+"/, 'refX="8"').replace(">", ' overflow="visible">');
        const chevron = id === "arrowhead-start" ? "0 0, 8 2.5, 0 5" : points;
        return `${opening}<polyline points="${chevron}" fill="none" stroke="var(--_line)" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" />`;
      },
    )
    .replace(
      /<polyline class="edge"([^>]*?) points="([^"]+)"([^>]*?)\s*\/>/g,
      (element, before: string, points: string, after: string) => {
        const path = roundedEdgePath(points, before.includes('data-arrow-start="true"'), before.includes('data-arrow-end="true"'));
        return path ? `<path class="edge"${before} d="${path}"${after} stroke-linecap="round" stroke-linejoin="round" />` : element;
      },
    );
}

export function renderArchitecture(input: string) {
  // Separate edges from bare node names that contain hyphens. Within labels,
  // normalize Mermaid break tags to the literal \n understood by beautiful-mermaid.
  const source = input
    .trim()
    .replace(
      /"[^"\n]*"|\|[^|\n]*\||\[[^\]\n]*\]|\([^()\n]*\)|\{[^{}\n]*\}|(<-->|-->|---|==>|-\.->)/g,
      (text, edge: string | undefined) => (edge ? " " + edge : text.replace(/<br[ \t]*\/?>/gi, "\\n")),
    );
  if (!/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\s*(?:\n|$)/i.test(source))
    throw new Error("Use a Mermaid flowchart direction such as flowchart TD");
  if (/^\s*(?:click|style|classDef|class|linkStyle|%%\{)\b/im.test(source) || /<[a-z!/]/i.test(source))
    throw new Error("Use plain node labels and connections in an architecture diagram");
  const lines = source
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("%%"));
  let groups = 0;
  for (const line of lines) {
    if (/^subgraph\s/.test(line)) {
      groups++;
      continue;
    }
    if (line === "end") {
      if (--groups < 0) throw new Error("Unmatched subgraph end");
      continue;
    }
    if (/^direction\s+(TD|TB|LR|RL|BT)$/i.test(line)) continue;
    const structure = line.replace(/"[^"]*"|\|[^|]*\|/g, "");
    const expected = structure.match(/-->|---|==>|-\.->/g)?.length ?? 0;
    const parsed = parseMermaid("flowchart TD\n" + line);
    if (!parsed.nodes.size || parsed.edges.length < expected || /(?:-->|---|==>|-\.->)\s*$/.test(structure))
      throw new Error("Incomplete diagram statement: " + line.slice(0, 120));
  }
  if (groups !== 0) throw new Error("Unfinished subgraph");
  const graph = parseMermaid(source);
  if (graph.nodes.size < 1 || graph.nodes.size > 150 || graph.edges.length > 300)
    throw new Error("Diagram requires 1–150 nodes and at most 300 edges");
  const pairs: Record<string, string> = { "[": "]", "(": ")", "{": "}" };
  let quoted = false;
  const stack: string[] = [];
  for (const ch of source) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && pairs[ch]) stack.push(pairs[ch]!);
    else if (!quoted && /[\])}]/.test(ch) && stack.pop() !== ch) throw new Error("Unbalanced node label");
  }
  if (quoted || stack.length) throw new Error("Unfinished node label");
  const oneLine = (label: string) => label.replace(/\s*\n\s*/g, " ");
  const label = (id: string) => oneLine(graph.nodes.get(id)?.label || id);
  const summary =
    graph.edges
      .map((e) => label(e.source) + (e.label ? " — " + oneLine(e.label) + " → " : " → ") + label(e.target))
      .join("\n") || [...graph.nodes.values()].map((n) => oneLine(n.label)).join(", ");
  const rendered = renderMermaidSVG(source, {
    font: "system-ui",
    bg: "#f4f4f2",
    fg: "#203d5d",
    accent: "#3976a9",
    line: "#788b9c",
    muted: "#47617a",
    surface: "#eef5fb",
    border: "#a2bbce",
    transparent: true,
  });
  const svg = styleFlowchart(rendered)
    .replace(/@import\s+url\([^\n]*?\);\s*/g, "")
    .replace(
      "</style>",
      "@media(prefers-color-scheme:dark){svg{--bg:#141414!important;--fg:#99cfff!important;--accent:#99cfff!important;--line:#8d8988!important;--muted:#99cfff!important;--surface:#00284d!important;--border:#1d3e5f!important}}</style>",
    );
  return { svg, summary };
}
