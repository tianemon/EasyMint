import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { environmentToolInternals } from "./environment-tool";

vi.mock("../pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));

describe("受管理环境变量", () => {
  it("shell 值按字面量转义，不能闭合引号注入命令", () => {
    expect(environmentToolInternals.shellLiteral("a'b; $(touch x)")).toBe("'a'\"'\"'b; $(touch x)'");
    expect(environmentToolInternals.parseManagedEnvironment(
      `export SAFE=${environmentToolInternals.shellLiteral("a'b; $(touch x)")}\nsource /tmp/evil\n`,
    )).toEqual({ SAFE: "a'b; $(touch x)" });
  });

  it("更新同名项且保留注释和其他变量", () => {
    const input = "# keep\nA=old\nB=value\n";
    expect(environmentToolInternals.updateKeyValue(input, "A", "new", (k, v) => `${k}=${v}`))
      .toBe("# keep\nB=value\nA=new\n");
  });

  it("移除变量不影响其他内容", () => {
    expect(environmentToolInternals.updateKeyValue("A=1\nB=2\n", "A", undefined, (k, v) => `${k}=${v}`))
      .toBe("B=2\n");
  });

  it("用户级持久化拒绝自动代码加载变量，但允许常用开发路径变量", () => {
    expect(environmentToolInternals.isDeniedUserVariable("NODE_OPTIONS")).toBe(true);
    expect(environmentToolInternals.isDeniedUserVariable("dyld_insert_libraries")).toBe(true);
    expect(environmentToolInternals.isDeniedUserVariable("PATH")).toBe(false);
    expect(environmentToolInternals.isDeniedUserVariable("JAVA_HOME")).toBe(false);
  });

  it("注册与设置环境变量保留用户 shell 配置，仍使用 EasyMint environment.sh", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "em-environment-tool-"));
    const homeMock = vi.spyOn(os, "homedir").mockReturnValue(home);
    const managed = path.join(home, ".easymint");
    const project = path.join(home, "project");
    vi.stubEnv("EASYMINT_HOME", managed);
    vi.resetModules();
    const input = Buffer.from([
      "export KEEP=1 # 这行是用户写的",
      "# >>> EasyMint managed environment >>>",
      '[ -f "$HOME/.easymint/environment.sh" ] && . "$HOME/.easymint/environment.sh"',
      "# <<< EasyMint managed environment <<<",
      "alias ll='ls -l'",
      "",
    ].join("\n"));
    const rcFiles = [".zshrc", ".zprofile", ".bashrc", ".bash_profile", ".profile"].map(name => path.join(home,name));
    const assertUnchanged = () => { for (const file of rcFiles) expect(fs.readFileSync(file)).toEqual(input); };
    try {
      for (const file of rcFiles) fs.writeFileSync(file, input);
      fs.mkdirSync(managed);
      fs.mkdirSync(project);
      fs.writeFileSync(path.join(managed,"environment.sh"), "export EXISTING='value'\n");
      const { createEnvironmentTool, readManagedEnvironment } = await import("./environment-tool");
      const tool = await createEnvironmentTool(project);
      assertUnchanged();
      expect(readManagedEnvironment()).toEqual({ EXISTING: "value" });
      const set = (scope: string) => tool.execute("test", { scope, name: "ADDED", value: "new value", action: "set" }, undefined, undefined, {} as never);
      await set("project");
      expect(fs.readFileSync(path.join(project,".env"), "utf8")).toBe('ADDED="new value"\n');
      if (process.platform !== "win32") {
        await set("user");
        expect(readManagedEnvironment()).toEqual({ EXISTING: "value", ADDED: "new value" });
      }
      assertUnchanged();
    } finally {
      homeMock.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
      fs.rmSync(home, {recursive:true,force:true});
    }
  });
});
