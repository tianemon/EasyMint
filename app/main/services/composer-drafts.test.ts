import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createComposerDraftStore } from "./composer-drafts";

it("reopens the latest exact text from disk and keeps draft owners separate", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-drafts-"));
  try {
    const drafts = createComposerDraftStore(root);
    const text = "  检查导出\n保留换行 🌿  ";
    drafts.save("project:one", "first edit");
    drafts.save("project:one", text);
    drafts.save("project:two", "other project");
    drafts.save("mibo", "MiBo draft");
    const reopened = createComposerDraftStore(root);
    expect(reopened.read("project:one")).toBe(text);
    expect(reopened.read("project:two")).toBe("other project");
    expect(reopened.read("mibo")).toBe("MiBo draft");

    reopened.save("project:one", "");
    expect(drafts.read("project:one")).toBe("");
    expect(drafts.read("mibo")).toBe("MiBo draft");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("moves the still-unsent text into a newly created conversation and preserves any existing draft", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-drafts-"));
  try {
    const drafts = createComposerDraftStore(root);
    drafts.save("project:one", "next message");
    expect(drafts.move("project:one", "session:one")).toBe("next message");
    expect(drafts.read("project:one")).toBe("");
    expect(drafts.read("session:one")).toBe("next message");
    drafts.save("project:one", "separate draft");
    expect(drafts.move("project:one", "session:one")).toBe("next message");
    expect(drafts.read("session:one")).toBe("next message");
    expect(drafts.read("project:one")).toBe("separate draft");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
