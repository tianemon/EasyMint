import { expect, it, vi } from "vitest";
import { createSubagentDocumentTool } from "./subagent-document-tool";
import { SUBAGENT_DOCUMENT_ENTRY } from "./subagent-attachments";

vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));

it("only reads entries from this branch and rejects unrelated custom records", async () => {
  const project = vi.fn();
  const tool = await createSubagentDocumentTool(() => [
    { type: "custom", customType: "unrelated", data: { id: "foreign", name: "other", text: "private" } },
    { type: "custom", customType: SUBAGENT_DOCUMENT_ENTRY, data: { id: "current", name: "file.md", text: "🙂hello" } },
  ], project);
  const execute = (id: string, offset?: number) => tool.execute("fixture", {id,offset}, undefined, undefined, {} as never);
  await expect(execute("foreign")).rejects.toThrow("不属于当前子会话");
  const result = await execute("current", 2);
  expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("hello") });
  expect(project).toHaveBeenCalledTimes(2);
});
