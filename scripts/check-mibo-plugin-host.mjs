// Verify an already built worker using a disposable local profile, with no
// provider credentials, real pairing or external channels.
import { fork } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const worker = resolve(process.argv[2] || "app/main/dist/mibo-host.cjs");
const resources = resolve(process.argv[3] || "resources");
const profile = await mkdtemp(join(tmpdir(), "mibo-package-check-"));
const root = join(profile, "host");
await mkdir(root);
async function check(fn) {
  const proc = fork(
    worker,
    ["serve", "--root", root, "--resources", resources, "--bootstrap", "true", "--host", "127.0.0.1", "--port", "0"],
    {
      cwd: dirname(worker),
      execArgv: [],
      env: {
        HOME: profile,
        USERPROFILE: profile,
        PATH: process.env.PATH,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        EASYMINT_MIBO_SUPERVISED: "1",
      },
    },
  );
  const exited = once(proc, "exit");
  const watchdog = setTimeout(() => proc.kill("SIGKILL"), 50000);
  try {
    const ready = await Promise.race([
      once(proc, "message"),
      exited.then(() => {
        throw Error("MiBo worker exited before ready");
      }),
    ]);
    const { type, address } = ready[0];
    assert.equal(type, "mibo-host/ready");
    const { url, credential, instanceId } = address;
    assert.equal(new URL(url).hostname, "127.0.0.1");
    const proxied = await fetch(url + "/chat", {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + credential,
        "X-Forwarded-Proto": "http",
      },
      body: JSON.stringify({ method: "plugin-runtime", args: [{ action: "admin", request: { action: "list" } }] }),
    });
    await proxied.text();
    assert.equal(proxied.status, 403, "an untrusted forwarding hop may not administer host code");
    const rpc = async (method, ...args) => {
      const response = await fetch(url + "/chat", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + credential },
        body: JSON.stringify({ method, args }),
      });
      const payload = await response.json();
      if (!response.ok || payload.error) throw Error(payload.error || "HTTP " + response.status);
      return payload.result;
    };
    const run = (q) => rpc("plugin-runtime", q);
    await fn({ rpc, instanceId, run, admin: (request) => run({ action: "admin", request }) });
  } finally {
    if (proc.connected) proc.send({ type: "mibo-host/stop" });
    const [code] = await exited;
    clearTimeout(watchdog);
    assert.equal(code, 0);
  }
}
const sample = async (name) =>
  JSON.parse(
    await readFile(join(resources, "prompts/mibo-skills/plugin-development/references", name + ".json"), "utf8"),
  );
try {
  const lists = await sample("list-kit"),
    units = await sample("units");
  let first, q;
  await check(async ({ rpc, instanceId, run, admin }) => {
    const env = await admin({ action: "environment" });
    console.log("MiBo worker", env.platform, env.arch, env.node, "esbuild", env.compiler);
    if (process.argv[4]) {
      for (const sample of [lists, units]) {
        const bundle = await readFile(join(process.argv[4], sample.manifest.id + ".mibo.json"), "utf8");
        const incoming = await admin({ action: "import", bundle });
        assert.equal(incoming.id, sample.manifest.id);
        assert.equal(
          (await admin({ action: "test", digest: incoming.digest })).passed,
          sample.manifest.tests?.length ?? 0,
        );
        const created = await admin({ action: "install", digest: incoming.digest });
        const got = await admin({ action: "inspect", id: created.id });
        const { installId, digest, id, revision } = got;
        const page = await run({ action: "page", ref: { id, installId, digest, revision }, command: "open" });
        assert.equal(page.html, JSON.parse(bundle).compiled.pages.main);
        await admin({ action: "remove", id, revision });
      }
      console.log("PASS portable sample import, activation and retrieved bytes");
    }
    const draft = await admin({ action: "write", id: "list-kit", ...lists });
    const pack = await admin({ action: "build", id: "list-kit", revision: draft.revision });
    assert.equal((await admin({ action: "test", digest: pack.digest })).passed, 1);
    first = await admin({ action: "install", digest: pack.digest });
    const pre = await admin({ action: "import", bundle: units });
    await admin({ action: "install", digest: pre.digest });
    const view = await rpc("view", 10, true);
    assert.deepEqual(
      view.pluginDirectory.items.map((v) => v.id),
      ["list-kit", "units"],
    );
    const { id, digest, revision, installId, placements } = view.pluginDirectory.items[0];
    const ref = { id, digest, revision, installId };
    const page = await run({ action: "page", ref, command: "open" });
    assert.equal(createHash("sha256").update(page.html).digest("hex"), placements[0].view.digest);
    q = {
      action: "invoke",
      ref,
      command: "open",
      requestId: randomUUID(),
      operation: "unique",
      input: { text: "杭州\n苏州\n杭州" },
    };
    const result = await run(q);
    assert.deepEqual(result, { text: "杭州\n苏州", removed: 1 });
    assert.deepEqual(await run(q), result);
    const state = await rpc("plugins", { instanceId });
    assert.equal(state.groups.find((s) => s.id === "list-kit").tools.length, 2);
    console.log("PASS build, install, private chat view, settings, verified page bytes and manual operation");
  });
  await check(async ({ rpc, instanceId, run, admin }) => {
    const installed = await admin({ action: "inspect", id: first.id });
    assert.equal(installed.revision, first.revision);
    assert.equal((await run({ ...q, requestId: randomUUID() })).removed, 1);
    const before = await rpc("plugins", { instanceId });
    const edit = {
      instanceId,
      revision: before.revision,
      packageRevision: before.packageRevision,
      generation: before.generation,
      change: { scope: "plugin", plugin: first.id, enabled: false },
    };
    const next = await rpc("plugins", edit);
    assert.equal(next.groups.find((v) => v.id === first.id).enabled, false);
    await assert.rejects(run(q));
    await assert.rejects(rpc("plugins", edit));
    const available = await run({ action: "directory" });
    assert.deepEqual(
      available.items.filter((v) => v.enabled).map((v) => v.id),
      ["units"],
    );
    const bundle = await admin({ action: "export", id: first.id });
    await admin({ action: "remove", id: first.id, revision: available.items.find((v) => v.id === first.id).revision });
    const again = await admin({ action: "import", bundle });
    await admin({ action: "install", digest: again.digest });
    assert.notEqual((await admin({ action: "inspect", id: first.id })).installId, q.ref.installId);
    await assert.rejects(run(q));
    console.log("PASS restart, settings conflict, disabled page, portable re-install and stale identity");
  });
} finally {
  await rm(profile, { recursive: true, force: true });
}
