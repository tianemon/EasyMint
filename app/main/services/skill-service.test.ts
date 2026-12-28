import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

import { dedupeExternalSkills, dedupeSelfSkills, readSkill } from "./skill-service";
import type { SkillManifest } from "./skill-service";

function m(name: string, level: SkillManifest["level"]): SkillManifest {
  return {
    name,
    description: "d",
    path: `/tmp/${level}/${name}`,
    level,
    source: level === "builtin" ? "builtin" : "authored",
    enabled: true,
  };
}

const live = (list: SkillManifest[]): SkillManifest[] => list.filter((s) => !s.shadowed);

it("keeps retired panel instructions out of the active Pi skill catalog", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "em-skills-current-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.resetModules();
  try {
    writeFileSync(path.join(home, "em-settings.json"), JSON.stringify({ importExternalSkills: false }));
    const {scanSkills, mergeIntoPiSkills} = await import("./skill-service");
    const builtins = scanSkills().filter(s => s.source === "builtin");
    const catalog = mergeIntoPiSkills(undefined, []);
    const direct = mergeIntoPiSkills(undefined, []).map(skill => skill.name);
    expect(direct.filter(name => name === "creation-guide" || name.startsWith("creation-flow-"))).toEqual([]);
    expect(direct).toContain("ui-ux-pro-max");
    const activeNames = catalog.map(s => s.name);
    expect(activeNames).toContain("ui-aesthetic");
    expect(activeNames).not.toContain("mibo-setup");
    expect(activeNames).not.toContain("easymint-guide");
    expect(mergeIntoPiSkills(undefined, [], true).filter(row => row.name.startsWith("creation-"))).toHaveLength(6);
    for (const retired of ["ui-sync","project-run"]) expect(activeNames).not.toContain(retired);
    for (const skill of builtins) {
      const body = readFileSync(path.join(skill.path,"SKILL.md"),"utf8");
      expect(body,skill.name).not.toMatch(/task\.json|issues\.json|run\.json|set_task_status|refresh_tasks|list_issues|set_issue_status|todo_write|复用本机配置|默认复制本机/);
    }
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(home,{recursive:true,force:true});
  }
});

it("scans Ponytail only when it is installed in the user's skill directory", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "em-skills-no-ponytail-preset-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.resetModules();
  try {
    writeFileSync(path.join(home, "em-settings.json"), JSON.stringify({ importExternalSkills: false }));
    const { scanSkills, mergeIntoPiSkills } = await import("./skill-service");
    const ponytailNames = ["ponytail", "ponytail-review", "ponytail-audit"];
    const names = scanSkills().map((skill) => skill.name);
    expect(names).toContain("brand-tokens");
    expect(names.filter((name) => ponytailNames.includes(name))).toEqual([]);

    const directory = path.join(home, "skills", "ponytail");
    mkdirSync(directory, { recursive: true });
    const filePath = path.join(directory, "SKILL.md");
    writeFileSync(filePath, "---\nname: ponytail\ndescription: User-installed skill\n---\n\nCustom instructions\n");

    expect(scanSkills().find((skill) => skill.name === "ponytail")).toMatchObject({
      source: "authored",
      path: directory,
    });
    expect(mergeIntoPiSkills(undefined, []).find((skill) => skill.name === "ponytail")?.filePath).toBe(filePath);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(home, { recursive: true, force: true });
  }
});

describe("dedupeSelfSkills", () => {
  it("全局与项目级同名 → 项目级胜出，全局标 shadowed（不静默丢弃）", () => {
    const list = [m("foo", "global"), m("foo", "project")];
    dedupeSelfSkills(list, new Set());
    expect(live(list).map((s) => s.level)).toEqual(["project"]);
    expect(list.find((s) => s.level === "global")?.shadowed).toBe(true);
  });

  it("内置与全局同名 → 全局胜出", () => {
    const list = [m("foo", "builtin"), m("foo", "global")];
    dedupeSelfSkills(list, new Set());
    expect(live(list).map((s) => s.level)).toEqual(["global"]);
  });

  it("三来源同名只留一条", () => {
    const list = [m("foo", "builtin"), m("foo", "global"), m("foo", "project")];
    dedupeSelfSkills(list, new Set());
    expect(live(list).map((s) => s.level)).toEqual(["project"]);
  });

  it("大小写同名视为同一 skill", () => {
    const list = [m("Foo", "global"), m("foo", "project")];
    dedupeSelfSkills(list, new Set());
    expect(live(list)).toHaveLength(1);
  });

  it("受保护的内置名恒优先（不被项目级顶替）", () => {
    const list = [m("example-skill", "builtin"), m("example-skill", "project")];
    dedupeSelfSkills(list, new Set(["example-skill"]));
    expect(live(list).map((s) => s.level)).toEqual(["builtin"]);
  });

  it("不同名互不影响", () => {
    const list = [m("a", "global"), m("b", "project"), m("c", "builtin")];
    dedupeSelfSkills(list, new Set());
    expect(live(list)).toHaveLength(3);
  });
});

function ext(name: string, level: "global" | "project", from: string): SkillManifest {
  return {
    name,
    description: "d",
    path: `/tmp/${from}-${level}/${name}`,
    level,
    source: "imported",
    enabled: true,
    importedFrom: from,
  };
}

describe("dedupeExternalSkills", () => {
  it("项目级胜过全局（对齐 Codex / Claude Code 官方）", () => {
    const list = [ext("foo", "global", "claude"), ext("foo", "project", "claude")];
    dedupeExternalSkills(list);
    expect(live(list).map((s) => s.level)).toEqual(["project"]);
    expect(list.find((s) => s.level === "global")?.shadowed).toBe(true);
  });

  it("跨 provider 也是项目级胜（scope 优先于 provider 顺序）", () => {
    const list = [ext("foo", "global", "codex"), ext("foo", "project", "github")];
    dedupeExternalSkills(list);
    expect(live(list).map((s) => s.importedFrom)).toEqual(["github"]);
  });

  it("同 scope 时保留 provider 顺序在前者（claude > codex > github）", () => {
    const list = [ext("foo", "global", "claude"), ext("foo", "global", "codex")];
    dedupeExternalSkills(list);
    expect(live(list).map((s) => s.importedFrom)).toEqual(["claude"]);
  });

  it("项目级三者同名：保留 claude", () => {
    const list = [
      ext("foo", "project", "claude"),
      ext("foo", "project", "codex"),
      ext("foo", "project", "github"),
    ];
    dedupeExternalSkills(list);
    expect(live(list).map((s) => s.importedFrom)).toEqual(["claude"]);
  });
});

function mkExternalSkill(root: string, platform: "claude" | "codex" | "pi"): string {
  const dir = path.join(root, `.${platform}`, "skills", "ext-proj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), "---\nname: ext-proj\ndescription: 外部测试\n---\n\n正文\n");
  return dir;
}

describe("readSkill 外部生态标注", () => {
  it("项目级外部目录(claude/codex/pi)与列表侧一致标 imported", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "em-readskill-"));
    onTestFinished(() => rmSync(root, {recursive:true,force:true}));
    for (const platform of ["claude", "codex", "pi"] as const) {
      const d = readSkill(mkExternalSkill(root, platform));
      expect(d?.source).toBe("imported");
      expect(d?.importedFrom).toBe(platform);
      expect(d?.level).toBe("project");
    }
  });
});
