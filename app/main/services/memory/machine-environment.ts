import { exec } from "node:child_process";
import os from "node:os";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { renderMachineSection, type MachineProbe } from "./machine-profile";
import { MACHINE_CACHE_MS, machineSnapshot, type MachineCache } from "./memory-source";

// Only fixed read-only commands from machine-profile.ts reach this adapter.
// A version check must not prompt, pin a package manager or download it.
function localProbe(signal: AbortSignal): MachineProbe {
  const env = {
    ...process.env,
    COREPACK_ENABLE_NETWORK: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    COREPACK_ENABLE_AUTO_PIN: "0",
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
  };
  return {
    platform: process.platform,
    arch: process.arch,
    env,
    run: (command) =>
      new Promise<string | null>((resolve) => {
        if (signal.aborted) return resolve(null);
        // Replace the POSIX shell with the probe so timeout/cancellation reaches the executable.
        exec(
          process.platform === "win32" ? command : "exec " + command,
          {
            cwd: os.homedir(),
            env,
            windowsHide: true,
            timeout: 3000,
            signal,
          },
          (error, stdout) => resolve(error ? null : stdout.trim()),
        );
      }),
  };
}

function basicMachine() {
  const cpu = os.cpus();
  return renderMachineSection({
    arch: process.arch,
    cpu: cpu[0]?.model,
    cores: cpu.length || undefined,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    os: os.type() + " " + os.release(),
    shell: process.env.SHELL ?? process.env.ComSpec,
    tools: {},
    fingerprint: "",
  });
}

/** One reader per desktop host. A slow probe never holds a new prompt open. */
export class MachineEnvironment {
  private cache: MachineCache = { at: 0 };
  private key?: string;
  private basic?: string;
  private pending?: Promise<string | undefined>;
  private controller = new AbortController();

  constructor(
    private probe = localProbe,
    private environment = () =>
      JSON.stringify([process.env.PATH, process.env.PATHEXT, os.homedir(), process.env.SHELL, process.env.ComSpec]),
  ) {}

  read(now = Date.now()) {
    const key = this.environment();
    if (this.key !== key) {
      this.reset();
      this.key = key;
    }
    const basic = (this.basic ??= basicMachine());
    if (this.cache.snapshot && now >= this.cache.at && now - this.cache.at < MACHINE_CACHE_MS) {
      return { section: this.cache.snapshot.section, basic, pending: undefined };
    }
    if (!this.pending) {
      const { signal } = this.controller;
      const cache = this.cache;
      this.pending = yieldToHost()
        .then(async () => {
          if (signal.aborted) return;
          const result = await machineSnapshot(this.probe(signal), cache, now);
          if (signal.aborted || key !== this.environment()) return;
          this.cache = result.cache;
          return result.snapshot.section;
        })
        .catch(() => undefined)
        .finally(() => {
          if (!signal.aborted) this.pending = undefined;
        });
    }
    return { section: basic, basic, pending: this.pending };
  }

  reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.pending = undefined;
    this.cache = { at: 0 };
    this.basic = this.key = undefined;
  }
}
