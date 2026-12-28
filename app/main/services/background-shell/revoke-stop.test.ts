import { describe, expect, it } from "vitest";
import { formatShellResult } from "./tool";
import type { BackgroundShell } from "./registry";

describe("后台命令退出通知", () => {
  const shell = {
    command: "sleep 900",
    startedAt: Date.now(),
    exitCode: null,
    stopped: true,
    output: "",
    logPath: "/tmp/shell.log",
  } as BackgroundShell;

  it("尾部预览去掉终端颜色，保留代码、配置和示例连接串", () => {
    const tail = "secret: false\napi_key=process.env.API_KEY\nhttps://user:example@fixture.invalid/";
    const output = "不在预览范围\n" + "line\n".repeat(7) + "\x1b[32m" + tail + "\x1b[0m";
    const notice = formatShellResult({ ...shell, stopped: false, exitCode: 0, output });
    expect(notice).toContain(tail);
    expect(notice).not.toContain("\x1b");
    expect(notice).not.toContain("不在预览范围");
  });

  it("权限切换撤销时不冒充用户手动停止", () => {
    expect(formatShellResult({ ...shell, stoppedBy: "revoke" })).toContain("后台命令 - 已随权限切换中止");
  });

  it("用户手动停止仍保持原文案", () => {
    expect(formatShellResult({ ...shell, stoppedBy: "user" })).toContain("后台命令 - 已由用户中止");
  });
});
