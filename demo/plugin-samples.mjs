import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { withCompiler } from "../scripts/mibo-plugin.mjs";

// Use the same pages and registry fields as MiBo. Only their host transport is faked.
export async function makeSamples(dir, examples) {
  const samples = await withCompiler(async ({ lists, units, compileProject, portable }) => {
    return Promise.all(
      [lists, units].map(async (project, i) => {
        const build = await compileProject(project, false, () => {});
        const { compiled, manifest: m } = portable(build),
          html = compiled.pages.main;
        const digest = createHash("sha256").update(html).digest("hex");
        const placements = m.placements.map(({ command, slot, icon }) => ({
          slot,
          command,
          icon,
          title: m.title,
          view: { id: "main", offline: m.views[0].offline, dialog: m.views[0].dialog, digest },
        }));
        const entry = {
          id: m.id,
          version: m.version,
          title: m.title,
          enabled: true,
          builtin: false,
          digest: compiled.digest,
          revision: i + 1,
          installId: "demo-" + i,
          placements,
        };
        const tools = m.operations.map(({ tool, input }) => ({
          name: tool.name,
          title: tool.title ?? "清单计数",
          description: tool.description,
          parameters: input,
          mode: "inherit",
          enabled: true,
          effective: "deferred",
        }));
        return { entry, tools, page: { html, digest } };
      }),
    );
  }, examples);
  writeFileSync(join(dir, "plugin-samples.json"), JSON.stringify(samples));
}
