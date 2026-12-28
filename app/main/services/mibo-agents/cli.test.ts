import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runCli } from "./cli";

it.each([true, false])("handles inherited output after CLI exit (abort = %s)", async (abort) => {
  const cwd = mkdtempSync(join(tmpdir(), "mibo-cli-"));
  const control = new AbortController();
  // The helper intentionally keeps both output streams open, without
  // belonging to the lifetime of the command that launched it.
  const helper = `
    const fs = require("node:fs");
    fs.writeFileSync("ready", "1");
    const end = Date.now() + 10000;
    setInterval(() => {
      if (!fs.existsSync("release") && Date.now() < end) return;
      if (!${abort}) fs.writeSync(1, "complete");
      fs.writeFileSync("finished", "1");
      process.exit(0);
    }, 15);
  `;
  const source = `
    const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], {
      stdio: ["ignore", "inherit", "inherit"]
    });
    child.once("spawn", () => {
      require("node:fs").writeFileSync("launched", "1");
      process.exit(0);
    });
  `;
  let settled = false;
  const pending = runCli(cwd, randomUUID(), { command: "node", source, cwd }, {}, () => {}, control.signal)
    .catch((error) => error)
    .finally(() => {
      settled = true;
    });
  try {
    await vi.waitFor(
      () => {
        expect(existsSync(join(cwd, "ready"))).toBe(true);
        expect(existsSync(join(cwd, "launched"))).toBe(true);
      },
      { timeout: 4000 },
    );
    expect(settled).toBe(false);
    if (abort) {
      control.abort();
      await vi.waitFor(() => expect(settled).toBe(true));
      expect(await pending).toBe(control.signal.reason);
    } else {
      writeFileSync(join(cwd, "release"), "1");
      expect(await pending).toMatchObject({ ok: true, stdout: "complete" });
    }
  } finally {
    writeFileSync(join(cwd, "release"), "1");
    await pending;
    if (existsSync(join(cwd, "launched")))
      await vi.waitFor(() => expect(existsSync(join(cwd, "finished"))).toBe(true), { timeout: 4000 });
    rmSync(cwd, { recursive: true, force: true });
  }
});
