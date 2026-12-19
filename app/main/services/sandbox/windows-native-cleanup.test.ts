import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { ownWindowsCommand, stopOwnedWindowsCommands, type CommandChild } from "./windows-command";

it("attempts other stops and keeps an unreleased command available for retry", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  const first = new EventEmitter();
  const second = new EventEmitter();
  let release!: () => void;
  const cleanup = new Promise<void>(resolve => { release = resolve; });
  const stopFirst = vi.fn().mockImplementationOnce(() => { throw new Error("job close failed"); }).mockImplementation(release);
  const stopSecond = vi.fn(() => { second.emit("close"); });
  try {
    ownWindowsCommand("command-test", first as unknown as CommandChild, stopFirst, cleanup);
    ownWindowsCommand("command-test", second as unknown as CommandChild, stopSecond);
    first.emit("close");
    await expect(stopOwnedWindowsCommands(["command-test"])).rejects.toThrow("部分 Windows 进程未完成回收");
    expect(stopSecond).toHaveBeenCalledOnce();
    await stopOwnedWindowsCommands(["command-test"]);
    expect(stopFirst).toHaveBeenCalledTimes(2);
    expect(stopSecond).toHaveBeenCalledOnce();
  } finally {
    release();
    first.emit("close");
    second.emit("close");
    Object.defineProperty(process, "platform", { value: platform });
  }
});
