// Operator-only companion to the disposable MiBo release fixture. No application
// binaries are changed, no product account is used, and the update is never clicked here.
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");

const sessionMs = 15 * 60_000;
const cleanupReserveMs = 35_000; // allow up to 8s for Electron and 25s for the fixture host
const inviteMs = 10 * 60_000;

function controls() {
  const controller = new AbortController();
  const signal = controller.signal;
  const operatorMs = sessionMs - cleanupReserveMs;
  const deadline = Date.now() + operatorMs;
  const stop = reason => controller.abort(reason);
  const interrupt = () => stop("已结束手测。");
  const timer = setTimeout(() => stop("手测操作窗口已到期，开始清理隔离实例。"), operatorMs);
  timer.unref();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  async function run({ temp, data, from, stable, url, instanceId, invite, hostClosed }) {
    if (signal.aborted) return;
    const address = new URL(url);
    if (address.protocol !== "http:" || address.hostname !== "127.0.0.1" || !address.port)
      throw Error("手测只接受临时端口上的 IPv4 回环 MiBo。");

    const desktopHome = path.join(temp, "desktop");
    const userHome = path.join(temp, "desktop-home");
    const pairingFile = path.join(temp, "pairing.json");
    const ledger = path.join(data, ".mibo-host-updates", "state.json");
    const app = process.env.MIBO_TEST_MAC_APP || "/Applications/EasyMint.app";
    const executable = path.join(app, "Contents", "MacOS", "EasyMint");
    fs.mkdirSync(desktopHome, { mode: 0o700 });
    fs.mkdirSync(userHome, { mode: 0o700 });

    let freshUntil = 0;
    let desktop;
    function issue() {
      const input = JSON.stringify({ url: address.origin, instanceId, invite: invite() });
      fs.writeFileSync(pairingFile, input, { mode: 0o600, flag: freshUntil ? "w" : "wx" });
      freshUntil = Date.now() + inviteMs;
    }
    issue();

    function launch() {
      if (desktop) return console.log("隔离版 EasyMint 已打开。");
      if (!path.isAbsolute(app)) throw Error("MIBO_TEST_MAC_APP 必须是绝对路径。");
      fs.accessSync(executable, fs.constants.X_OK);
      const env = Object.fromEntries(["PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR"].flatMap(key =>
        process.env[key] ? [[key, process.env[key]]] : []));
      const proc = spawn(executable, [], {
        env: { ...env, HOME: userHome, EASYMINT_HOME: desktopHome }, cwd: userHome,
        stdio: "ignore", detached: true,
      });
      const closed = new Promise(resolve => proc.once("close", resolve));
      desktop = { proc, closed };
      proc.once("error", () => console.error("无法启动隔离版 EasyMint，请检查安装包路径。"));
      void closed.then(code => { if (desktop?.proc === proc) desktop = undefined; if (!signal.aborted) console.log(`隔离版 EasyMint 已退出（${code ?? "已终止"}）。`); });
    }

    console.log(`隔离手测已就绪：${address.origin}，${from} → ${stable}（本地发布夹具，不是线上发布）。`);
    console.log(`剩余 ${Math.ceil((deadline - Date.now()) / 1000)} 秒。输入 open 启动隔离版 EasyMint；输入 copy 才复制一次性配对信息；验收完输入 done。`);
    console.log(`在隔离窗口选择 MiBo → 连接已有 MiBo，粘贴并连接；进入 MiBo 主机后点击「一键更新 MiBo」。临时配对文件：${pairingFile}`);

    const consoleInput = createInterface({ input: process.stdin });
    consoleInput.on("line", line => {
      if (signal.aborted) return;
      try {
        switch (line.trim()) {
          case "open": launch(); break;
          case "copy": {
            if (Date.now() >= freshUntil || !fs.existsSync(path.join(data, "mibo-invitation.json"))) issue();
            const copied = spawnSync("/usr/bin/pbcopy", { input: fs.readFileSync(pairingFile), stdio: ["pipe", "ignore", "ignore"] });
            if (copied.error || copied.status !== 0) throw Error("无法复制，请在 Mac 本地终端重试。");
            console.log("隔离实例的一次性配对信息已复制，请直接粘贴到隔离窗口。");
            break;
          }
          case "done": interrupt(); break;
          default: console.log("可用命令：open、copy、done。");
        }
      } catch { console.error("本地手测操作失败。检查候选安装路径或本机剪贴板可用性。"); }
    });
    consoleInput.once("close", () => stop("操作终端已关闭，开始清理隔离实例。"));
    void hostClosed.then(() => stop("隔离 MiBo 提前退出，未替代界面的验收结果。"));

    let lastPhase = "idle";
    try {
      while (!signal.aborted) {
        // The UI must itself verify real /status after reconnect. This local ledger only
        // reports what the isolated supervisor did, and never reads/prints pairing credentials.
        if (fs.existsSync(ledger)) {
          const { phase, target, active } = JSON.parse(fs.readFileSync(ledger, "utf8"));
          if (target === stable && phase !== lastPhase) {
            if (phase === "preparing") console.log("宿主已接到点击，正在准备候选包。");
            if (phase === "restarting") console.log("宿主正在重启。");
            if (phase === "succeeded" && active?.version === stable)
              console.log(`隔离宿主已确认并提交 ${stable}。请在窗口确认重新连接和目标版本，再输入 done。`);
            if (phase === "failed") console.log("隔离宿主报告更新失败；原因可在隔离窗口查看。");
            lastPhase = phase;
          }
        }
        await delay(500, undefined, { signal }).catch(err => { if (!signal.aborted) throw err; });
      }
      console.log(signal.reason);
    } finally {
      consoleInput.close();
      process.stdin.pause();
      if (desktop) {
        const { proc, closed } = desktop;
        proc.kill("SIGTERM");
        const limit = setTimeout(() => {
          // Same isolated desktop process group only; never target the normal desktop.
          if (proc.pid && proc.exitCode === null && proc.signalCode === null) try { process.kill(-proc.pid, "SIGKILL"); } catch {}
        }, 8_000);
        limit.unref();
        try { await closed; } finally { clearTimeout(limit); }
      }
    }
  }

  return { signal, run, dispose() {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  } };
}

module.exports = { controls };
