import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { captureReplyPages, messagePages, isPagePlacement } from "./reply-pages";
import { ReplyFileWrites } from "./reply-file-writes";
import { listAssets, publishAsset, snapshotFile, type AssetProject } from "./chat-asset-store";
import { pageStateFile, readPageState, savePageState } from "./page-state-store";
import { replyParts, visualMarker, copyReplyPages } from "../../shared/reply-parts";
import { selectionContext, stripSelectionContext, parsePageState } from "../../shared/page-state";

const marker = (file: string) =>
  visualMarker + JSON.stringify({ path: file, title: "试用页面" }) + "\uE201";
const msg = (text: string) => ({
  content: [{ type: "text", text }],
  stopReason: "stop",
});
let tmp: string, project: AssetProject;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "em-reply-page-"));
  project = { id: "project-a", path: path.join(tmp, "project") };
  vi.stubEnv("EASYMINT_HOME", path.join(tmp, "profile"));
  await mkdir(project.path);
  await writeFile(path.join(project.path, "demo.html"), "<p>first</p>");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(tmp, { recursive: true, force: true });
});
describe("inline page source and identity", () => {
  it("accepts only explicit root references, preserving examples and ordinary HTML", () => {
    const ref = marker("demo.html");
    const examples = [
      "~~~html",
      "<p>hello</p>",
      "~~~",
      "",
      "> " + ref,
      "",
      "- " + ref,
      "",
      "~~~text",
      ref,
      "~~~",
      "",
      "`example",
      ref,
      "in code`",
      "",
      "[页面](demo.html)",
    ].join("\n");
    const text = "before\n" + ref + "\nafter\n\n" + examples;
    expect(replyParts(text).filter((p) => p.reference)).toHaveLength(1);
    expect(copyReplyPages(text)).toBe(text.replace(ref, "试用页面"));
    expect(copyReplyPages(examples)).toBe(examples);
    expect(
      messagePages({
        content: [
          {
            type: "text",
            text: ref,
            textSignature: '{"v":1,"phase":"commentary"}',
          },
        ],
      }),
    ).toHaveLength(0);
    expect(messagePages({ ...msg(ref), stopReason: "aborted" })).toHaveLength(0);
    expect(
      messagePages({
        content: [
          { type: "text", text: ref.slice(0, 2) },
          { type: "text", text: ref.slice(2) },
        ],
      }),
    ).toHaveLength(1);
  });
  it("captures original bytes exactly once, independently for two occurrences, turns and sessions", async () => {
    const check = async () => {};
    const ref = marker("demo.html");
    const first = msg(ref + "\n\n" + ref);
    await Promise.all([
      captureReplyPages(project, "A", "entry", first, check),
      captureReplyPages(project, "A", "entry", first, check),
    ]);
    await writeFile(path.join(project.path, "demo.html"), "<p>revision</p>");
    await captureReplyPages(project, "A", "entry", first, check);
    await captureReplyPages(project, "A", "later", msg(ref), check);
    await captureReplyPages(
      project,
      "B",
      "entry",
      msg(marker(path.join(project.path, "demo.html"))),
      check,
    );
    expect(await listAssets(project)).toEqual([]);
    const versions = await listAssets(project, undefined, true);
    expect(new Set(versions.map((v) => v.assetId)).size).toBe(4);
    for (const v of versions) {
      const first = v.entryId === "entry" && v.sessionId === "A";
      expect(await readFile(await snapshotFile(project, v), "utf8")).toBe(
        first ? "<p>first</p>" : "<p>revision</p>",
      );
      expect(
        await isPagePlacement(
          project,
          {
            sessionId: v.sessionId,
            entryId: v.entryId,
            slot: Number(v.callId.split("/")[1]),
          },
          v,
        ),
      ).toBe(true);
    }
  });
  it("skips unavailable or linked pages and an outside symlink without blocking other references", async () => {
    await writeFile(path.join(tmp, "outside.html"), "outside");
    await symlink(path.join(tmp, "outside.html"), path.join(project.path, "link.html"));
    await writeFile(path.join(project.path, "multi.html"), '<link rel="stylesheet" href="app.css">');
    const pages = ["missing.html", "../outside.html", "link.html", "multi.html", "demo.html"]
      .map(marker)
      .join("\n\n");
    expect(await captureReplyPages(project, "A", "entry", msg(pages), async () => {})).toBe(1);
    expect((await listAssets(project, "A", true))[0]?.callId).toBe("reply-page/4");
  });
});
describe("page state snapshots", () => {
  it("serializes replacements and scopes private UI state to one version and occurrence", async () => {
    const at = { sessionId: "A", entryId: "entry", slot: 0 },
      asset = { assetId: "a", version: 1 };
    const file = pageStateFile(project, at, asset);
    const first = savePageState(
      file,
      JSON.stringify({ modelContent: "old", privateContent: "previous" }),
    );
    const last = savePageState(
      file,
      JSON.stringify({
        modelContent: { filter: "video", selected: null },
        privateContent: "scroll-12",
      }),
    );
    expect(await readPageState(file)).toEqual({
      modelContent: { filter: "video", selected: null },
      privateContent: "scroll-12",
    });
    await Promise.all([first, last]);
    for (const other of [
      pageStateFile(project, { ...at, slot: 1 }, asset),
      pageStateFile(project, { ...at, sessionId: "B" }, asset),
      pageStateFile(project, at, { ...asset, version: 2 }),
      pageStateFile({ ...project, id: "B" }, at, asset),
    ])
      expect(await readPageState(other)).toBeNull();
    expect(() => savePageState(file, JSON.stringify({ privateContent: "图".repeat(6000) }))).toThrow(
      "16 KiB",
    );
    await savePageState(file, '{"privateContent":"private only"}');
    expect((await readPageState(file))?.modelContent).toBeNull();
    expect(() => parsePageState('{"unexpected":true}')).toThrow();
  });
  it("keeps only explicit model content on the user request, including when reloading older messages", () => {
    const target = {
      assetId: "00000000-0000-4000-a000-000000000001",
      version: 2,
    };
    const values: import("../../shared/page-state").JsonValue[] = [
      null,
      { filter: "视频", selected: null },
      { title: "one\ntwo", id: "row-2" },
      false,
      0,
    ];
    for (const value of values) {
      const raw = "这项来自哪个会话？\n" + selectionContext(target, value);
      expect(stripSelectionContext(raw)).toBe("这项来自哪个会话？");
      if (value !== null) expect(raw).toContain(JSON.stringify(value));
    }
  });
});

describe("ordinary file delivery", () => {
  const check = async () => {};
  const link = "[**设计稿**](<report draft.md>)";
  async function writeOutput(writes: ReplyFileWrites, file: string, content: string) {
    const done = await writes.start("write", { path: file }, project.path);
    await writeFile(path.join(project.path, file), content);
    await done?.(true);
  }

  it("publishes successful final links exactly once and skips references, quoted links and code samples", async () => {
    const writes = new ReplyFileWrites(project);
    await writeOutput(writes, "report draft.md", "# Delivered");
    await writeOutput(writes, "only-example.md", "# Sample");
    await writeFile(path.join(project.path, "prior.md"), "# Reference");
    const answer = msg(
      "- " +
        link +
        "\n- [另一引用](report%20draft.md)\n- [旧文件](prior.md)\n\n" +
        "> [示例](only-example.md)\n\n~~~md\n[示例](only-example.md)\n~~~",
    );
    const files = { writes, writable: () => true };
    await captureReplyPages(project, "A", "out", answer, check, files);
    await captureReplyPages(project, "A", "out", answer, check, files);
    const [output, extra] = await listAssets(project, "A", true);
    expect(extra).toBeUndefined();
    expect(output).toMatchObject({
      title: "设计稿",
      version: 1,
      entryId: "out",
      replyLinks: ["report draft.md"],
    });
    expect(output).toMatchObject({ referenceOnly: true, currentFile: true });
    await expect(snapshotFile(project, output!)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(project.path, output!.sourcePath), "utf8")).toBe("# Delivered");
  });

  it("keeps explicit snapshots intact while ordinary deliveries update the current file across sessions", async () => {
    const file = path.join(project.path, "report draft.md");
    await writeFile(file, "# Archived V1");
    const archive = await publishAsset(
      project,
      { sessionId: "A", entryId: "old", callId: "explicit-freeze" },
      { path: file },
      check,
    );
    for (const [sessionId, text] of [
      ["A", "# Working A"],
      ["B", "# Working B"],
    ]) {
      const writes = new ReplyFileWrites(project);
      await writeOutput(writes, "report draft.md", text);
      await captureReplyPages(project, sessionId!, "edit-" + sessionId, msg(link), check, {
        writes,
        writable: () => true,
      });
    }
    const current = (await listAssets(project)).filter((row) => row.referenceOnly);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({
      sessionId: "B",
      currentFile: true,
      sourcePath: "report draft.md",
    });
    const sessionA = (await listAssets(project, "A")).find((row) => row.referenceOnly);
    expect(sessionA?.entryId).toBe("edit-A");
    expect((await listAssets(project, undefined, true)).filter((row) => row.referenceOnly)).toHaveLength(
      2,
    );
    await expect(snapshotFile(project, current[0]!)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(await snapshotFile(project, archive), "utf8")).toBe("# Archived V1");
    expect(await readFile(file, "utf8")).toBe("# Working B");
  });

  it("requires matching write evidence and a completed writable turn", async () => {
    const writes = new ReplyFileWrites(project);
    await writeOutput(writes, "report draft.md", "# Delivered");
    const files = { writes, writable: () => true };
    await captureReplyPages(
      project,
      "A",
      "cancelled",
      { ...msg(link), stopReason: "aborted" },
      check,
      files,
    );
    await captureReplyPages(project, "A", "readonly", msg(link), check, {
      ...files,
      writable: () => false,
    });
    await writeFile(
      path.join(project.path, "report draft.md"),
      "Changed by another writer before commit",
    );
    await captureReplyPages(project, "A", "changed", msg(link), check, files);
    expect(await listAssets(project)).toEqual([]);
  });

  it("does not duplicate publication when the producing tool already registered the bytes", async () => {
    const writes = new ReplyFileWrites(project);
    await writeOutput(writes, "report draft.md", "# Delivered");
    const published = await publishAsset(
      project,
      { sessionId: "A", entryId: "tool", callId: "native" },
      { path: "report draft.md" },
      check,
    );
    writes.markPublished(published);
    await captureReplyPages(project, "A", "final", msg(link), check, {
      writes,
      writable: () => true,
    });
    expect(await listAssets(project, "A", true)).toEqual([published]);
  });

  it("collects links in table headers and cells once, leaving quoted and literal examples alone", async () => {
    const writes = new ReplyFileWrites(project);
    for (const file of ["first.md", "second.md", "sample.md"]) await writeOutput(writes, file, file);
    const table = "| [首稿](first.md) | 编辑 |\n| --- | --- |\n| [首稿](first.md) | [终稿](second.md) |";
    const quoted = "> | 示例 |\n> | --- |\n> | [样例](sample.md) |";
    const body = table + "\n\n" + quoted + "\n\n" + "`[样例](sample.md)`";
    await captureReplyPages(project, "A", "table", msg(body), check, { writes, writable: () => true });
    expect((await listAssets(project)).map((row) => row.title).sort()).toEqual(["终稿", "首稿"].sort());
  });

  it("does not claim a file made by another process during an unrelated foreground command", async () => {
    const writes = new ReplyFileWrites(project);
    const done = await writes.start(
      "bash",
      { command: 'node -e "setTimeout(()=>{},100)"' },
      project.path,
    );
    const command = promisify(execFile)(process.execPath, ["-e", "setTimeout(()=>{},100)"], {
      cwd: project.path,
    });
    await writeFile(path.join(project.path, "external.md"), "Other writer");
    await command;
    await done?.(true);
    await captureReplyPages(project, "A", "unrelated", msg("[资料](external.md)"), check, {
      writes,
      writable: () => true,
    });
    expect(await listAssets(project)).toEqual([]);
  });

  it.each([
    ["bash", 'cat input > "terminal output.md"'],
    ["bash", 'cp input "terminal output.md"'],
    ["powershell", 'Copy-Item -LiteralPath input -Destination "terminal output.md"'],
    ["powershell", 'Set-Content -LiteralPath "terminal output.md" -Value sample'],
  ])(
    "accepts a changed explicit destination for %s %s and rejects an unchanged or failed result",
    async (tool, command) => {
      const dest = path.join(project.path, "terminal output.md");
      const writes = new ReplyFileWrites(project);
      const end = await writes.start(tool, { command }, project.path);
      await writeFile(dest, "delivered");
      await end?.(true);
      const canonical = await realpath(dest);
      expect(writes.proves(canonical, await stat(dest))).toBe(true);
      for (const success of [true, false]) {
        const other = new ReplyFileWrites(project);
        const finish = await other.start(tool, { command }, project.path);
        if (!success) await writeFile(dest, "partial");
        await finish?.(success);
        expect(other.produced).toBe(false);
      }
    },
  );

  it("keeps conditional commands and overlapping writes to the same file out of both sessions", async () => {
    const a = new ReplyFileWrites(project),
      b = new ReplyFileWrites(project);
    const file = path.join(project.path, "terminal.md");
    const maybe = await a.start("bash", { command: "false && cp a terminal.md || true" }, project.path);
    await writeFile(file, "unrelated");
    await maybe?.(true);
    expect(a.produced).toBe(false);
    const first = await a.start("bash", { command: "cat a >terminal.md" }, project.path);
    const second = await b.start("write", { path: file }, project.path);
    await writeFile(file, "shared");
    await first?.(true);
    await second?.(true);
    expect(a.produced).toBe(false);
    expect(b.produced).toBe(false);
  });

  it("keeps a single page snapshot and a metadata-only download link for the same HTML", async () => {
    const writes = new ReplyFileWrites(project);
    await writeOutput(writes, "demo.html", "<p>Shared prototype</p>");
    await captureReplyPages(
      project,
      "A",
      "out",
      msg(marker("demo.html") + "\n\n[下载](demo.html)"),
      check,
      {
        writes,
        writable: () => true,
      },
    );
    const rows = await listAssets(project, "A", true);
    expect(rows).toHaveLength(2);
    const page = rows.find((row) => row.callId === "reply-page/0")!;
    const reference = rows.find((row) => row.referenceOnly)!;
    expect(page).toMatchObject({ display: "inline", inlineOnly: true });
    expect(reference).toMatchObject({ currentFile: true, replyLinks: ["demo.html"] });
    expect(await isPagePlacement(project, { sessionId: "A", entryId: "out", slot: 0 }, page)).toBe(true);
    await writeFile(path.join(project.path, "demo.html"), "<p>Changed after delivery</p>");
    expect(await readFile(await snapshotFile(project, page), "utf8")).toBe("<p>Shared prototype</p>");
    await expect(snapshotFile(project, reference)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
