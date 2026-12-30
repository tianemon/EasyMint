import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, linkSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it, vi } from "vitest";
import { DialogueStore } from "./store";
import { skillTools } from "./skills";
vi.mock("../../utils/paths", () => ({ getResourcesDir: () => path.resolve("resources") }));

it("keeps references lazy and separate, enforces live activation and contains skill paths", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-library-"));
  const src = path.join(home, "skills");
  const dir = path.join(src, "diary");
  mkdirSync(path.join(dir, "references"), { recursive: true });
  const header = "---\nname: diary\ndescription: 旅途记录\n---\n";
  const file = path.join(dir, "SKILL.md");
  writeFileSync(file, header + "正文内容");
  writeFileSync(path.join(dir, "references", "plan.md"), "参考内容");
  writeFileSync(path.join(home, "secret.md"), "SECRET");
  let manager = true;
  const generation = randomUUID();
  const call = async (name: string, args: object) => {
    const tools = skillTools(
      new DialogueStore(home, generation),
      () => ({ builtin: path.resolve("resources/prompts/mibo-skills"), local: src }),
      () => {},
      () => {
        if (!manager) throw Error("管理设备");
      },
    );
    const reply = await tools
      .find((t) => t.name === name)!
      .execute(randomUUID(), args, undefined, undefined, {} as never);
    return JSON.parse((reply.content[0] as { text: string }).text);
  };
  try {
    const items = await call("list_skills", {});
    expect(items.unavailable).toEqual([]);
    expect(items.items.map((t: { skillId: string }) => t.skillId)).toEqual(
      expect.arrayContaining([
        "local/diary",
        "builtin/journal-layout",
        "builtin/working-notes",
        "builtin/plugin-development",
      ]),
    );
    expect(JSON.stringify(items)).not.toMatch(/正文内容|参考内容/);
    for (const query of ["手帐插画", "手账插画", " 手账  插画 水粉 ", "JOURNAL 图鉴"]) {
      const result = await call("list_skills", { query });
      expect(result.items.map((item: { skillId: string }) => item.skillId)).toEqual(["builtin/journal-layout"]);
      expect(JSON.stringify(result)).not.toContain("references/");
    }
    expect((await call("list_skills", { query: "手账 不存在的领域" })).items).toEqual([]);
    const plugins = "builtin/plugin-development";
    const guide = await call("read_skill", { skillId: plugins });
    expect(guide.text).toContain("plugin_project");
    expect(guide.text).toContain("mibo.features");
    const background = await call("read_skill", { skillId: plugins, file: "references/text-count.json" });
    expect(JSON.parse(background.text).manifest.placements ?? []).toEqual([]);
    expect((await call("read_skill", { skillId: plugins, file: "references/contract.md" })).text).toContain(
      "baseDigest",
    );
    expect(JSON.stringify(items)).not.toContain("mibo.ui.mount");
    const skillId = "local/diary";
    const body = await call("read_skill", { skillId });
    expect(body.text.trim()).toBe("正文内容");
    expect((await call("read_skill", { skillId, file: "references/plan.md" })).text).toBe("参考内容");
    expect(
      (await call("read_skill", { skillId: "builtin/journal-layout", file: "references/layouts.md" })).text,
    ).toContain("圆章");
    symlinkSync(path.join(home, "secret.md"), path.join(dir, "references", "linked.md"));
    linkSync(path.join(home, "secret.md"), path.join(dir, "references", "hard.md"));
    for (const ref of ["references/linked.md", "references/hard.md", "references/../../../secret.md", "/secret.md"]) {
      await expect(call("read_skill", { skillId, file: ref })).rejects.toThrow();
    }
    await call("manage_skill", { skillId, enabled: false });
    await expect(call("read_skill", { skillId })).rejects.toThrow(/停用/);
    manager = false;
    await expect(call("manage_skill", { skillId, enabled: true })).rejects.toThrow(/管理设备/);
    manager = true;
    await call("manage_skill", { skillId, enabled: true });
    writeFileSync(file, header + "第二版");
    await expect(call("read_skill", { skillId, revision: body.revision })).rejects.toThrow(/更新/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
