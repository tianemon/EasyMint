import { z } from "zod";
import type { ScheduledTasks } from "../schedule/service";
import type { ProjectPlugins } from "./host";
import { modes } from "../../../shared/project-plugins";

// A project grant can inspect its own inventory and change existing project
// settings. It never transports executable code, global settings or UI cards.
const id = z.string().min(1);
const revision = z.int().positive();
export const projectCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["plugins", "tools", "skills", "schedules"]), query: z.string().optional() }),
  z.strictObject({
    action: z.literal("configure"),
    id,
    installId: z.uuid(),
    revision,
    name: id.optional(),
    enabled: z.boolean().optional(),
    mode: z.enum(modes).optional(),
  }),
  z.strictObject({
    action: z.literal("schedule"),
    id: z.uuid(),
    revision,
    state: z.enum(["pause", "resume", "end"]),
  }),
]);
export type ProjectCommand = z.output<typeof projectCommand>;
export async function manageProject(
  host: ProjectPlugins,
  projectId: string,
  command: ProjectCommand,
  check: () => void,
  schedules?: ScheduledTasks,
) {
  check();
  await host.packages.ready;
  check();
  host.check();
  const q = "query" in command ? command.query?.trim().toLowerCase() : undefined;
  const matches = (...data: string[]) => !q || data.some((s) => s.toLowerCase().includes(q));
  if (command.action === "skills") {
    const { scanSkills } = await import("../skill-service");
    check();
    host.check();
    return scanSkills(host.root)
      .filter((s) => matches(s.name, s.description))
      .map(({ name, level, enabled, source, shadowed, disableModelInvocation }) => ({ name, level, enabled, source, shadowed, disableModelInvocation }));
  }
  if (command.action === "schedules" || command.action === "schedule") {
    if (!schedules) throw Error("当前 EasyMint 客户端未启用定时计划");
    const rows = schedules
      .list(undefined, "status")
      .map((r) => r.task)
      .filter((t) =>
        t.sessionTarget?.kind === "development"
          ? t.sessionTarget.projectId === projectId && t.sessionTarget.cwd === host.root
          : !t.sessionTarget && t.projectId === projectId,
      );
    const brief = (t: (typeof rows)[number]) => ({
      id: t.id,
      title: t.title,
      state: t.state,
      revision: t.revision,
      nextAt: t.nextAt,
    });
    if (command.action !== "schedule") return rows.filter((t) => matches(t.title)).map(brief);
    if (!rows.some((t) => t.id === command.id)) throw Error("未找到此项目的客户端计划");
    check();
    return brief(schedules.setState(command.id, command.revision, command.state));
  }
  if (command.action === "configure") {
    const { id, installId, revision, enabled, name, mode } = command;
    if (host.packages.store.get(id)?.installId !== installId) throw Error("插件已重装，请重新核对");
    check();
    const saved = host.packages.store.edit(id, revision, { name, enabled, mode });
    return {
      id,
      revision: saved.revision,
      enabled: saved.enabled,
      tool: name ? { name, ...saved.rules[name] } : undefined,
    };
  }
  const { entries, tools } = host.directory();
  if (command.action === "tools")
    return {
      session: tools
        .filter((t) => matches(t.name, t.source))
        .map(({ name, mode, active, source }) => ({ name, mode, active, source })),
      plugins: entries.flatMap((e) =>
        e.tools
          .filter((t) => matches(t.name, t.title, e.id))
          .map((t) => ({
            plugin: e.id,
            installId: e.installId,
            revision: e.revision,
            name: t.name,
            enabled: t.enabled && e.enabled,
            mode: t.effective,
          })),
      ),
    };
  return entries
    .filter((r) => matches(r.title, r.id))
    .map(({ id, installId, revision, title, version, enabled, skills, builtin }) => ({
      id,
      installId,
      revision,
      title,
      version,
      enabled,
      skills,
      builtin,
    }));
}
