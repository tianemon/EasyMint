import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { createEnhancedReadTool } from "./enhanced-read";
import { pastedTextStore } from "./pasted-text";
import { readonlyDenyReason } from "./permission/agent-permission-service";

it("reads a long single-line paste in read-only mode through validated continuation offsets", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "em-read-paste-"));
  try {
    vi.stubEnv("EASYMINT_HOME", root);
    const text = "\ufeff开始" + "中".repeat(25_000) + "结尾";
    const file = await pastedTextStore().save(text);
    const tool = await createEnhancedReadTool(root, [createReadTool(root)]);
    expect(readonlyDenyReason("read")).toBeNull();
    expect(readonlyDenyReason("bash")).not.toBeNull();
    const explicitLine = await tool.execute("call", {path:file.path,offset:1,limit:1});
    expect(JSON.parse(explicitLine.content[0].text).text).toBe(text.slice(0,12_000));
    const secondLine = await pastedTextStore().save("前一行\n" + text);
    const later = await tool.execute("call", {path:secondLine.path,offset:2,limit:1});
    expect(JSON.parse(later.content[0].text)).toMatchObject({offset:4,text:text.slice(0,12_000)});
    let offset: number | null = 0, received = "";
    while (offset !== null) {
      const args = validateToolArguments(tool, { type:"toolCall", id:"call", name:"read", arguments:{ path:file.path, pasteOffset:offset } });
      const result = await tool.execute("call", args);
      const page = JSON.parse(result.content[0].text);
      received += page.text;
      offset = page.nextOffset;
    }
    expect(received).toBe(text);
    const ordinary = path.join(root, file.name.replace(/-[0-9a-f]{8}\.txt$/, ".txt"));
    await writeFile(ordinary, text);
    const normal = await tool.execute("call", {path:ordinary});
    expect(normal.content[0].text).toContain("exceeds 50.0KB limit");
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});
