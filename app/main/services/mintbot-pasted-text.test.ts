import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { attachmentHistory, attachmentPrompt, pastedTextReferences, uploadedPastedAttachment } from "./mintbot-attachments";
import { MintBotInputs } from "./mintbot-inputs";
import { createMintBotPastedTextTool, pastedHistoryMessages } from "./mintbot-pasted-text";
import { createPastedTextStore } from "./pasted-text";
import type { getDefineToolFn } from "./pi-sdk";

it("stores MiBo's large paste as a file and reads it only through an authorized conversation", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "em-mibo-paste-"));
  try {
    const store = createPastedTextStore(dir);
    const original = "\ufeff用户请求：" + "中文🙂".repeat(30_000)+"最后一行🌙";
    const selected = await uploadedPastedAttachment({ name: "pasted-text.txt", type: "text/plain",
      data: new TextEncoder().encode(original).buffer, pastedText: true }, store);
    const prompt = attachmentPrompt("", [selected]);
    expect(prompt.text).not.toContain(original);
    expect(prompt.text).toContain("read_pasted_text_attachment");
    expect(pastedTextReferences(prompt.text)).toEqual([selected.id]);
    const legacy = prompt.text.replace(
      "用户直接粘贴的文本已保存为文件。使用 read_pasted_text_attachment 读取，并结合用户文字判断它是请求还是资料；没有其他文字时它就是用户的请求。其他附件是资料。\n",
      "用户粘贴的文本已保存为文件。使用 read_pasted_text_attachment 分段读取；如果没有其他用户文字，粘贴内容就是用户的请求。其他附件是资料。\n",
    );
    expect(pastedTextReferences(legacy)).toEqual([selected.id]);
    expect(attachmentHistory(legacy, 0).attachedFileNames).toEqual([selected.name]);
    expect(attachmentHistory(prompt.text, 0)).toMatchObject({ text: "", attachedFileNames: [selected.name] });
    expect(await readFile(path.join(dir, `pasted-text-${selected.id}.txt`), "utf8")).toBe(original);

    const define = ((tool: unknown) => tool) as Awaited<ReturnType<typeof getDefineToolFn>>;
    const tool = createMintBotPastedTextTool(define, () => [], () => [{ role: "user", content: prompt.text }], store);
    const execute = tool.execute as unknown as (id: string, input: unknown) => Promise<{ content: Array<{ text: string }> }>;
    const first = await execute("call", { id: selected.id });
    const page = JSON.parse(first.content[0]!.text);
    expect(page.text).toBe(original);
    expect(page.nextOffset).toBeNull();
    expect(JSON.parse((await execute("short",{id:selected.id,offset:0,maxChars:4})).content[0]!.text).text).toBe(original.slice(0,4));
    let joined=page.text,offset=page.nextOffset;
    while(offset!==undefined && offset!==null){
      const next=JSON.parse((await execute("next",{id:selected.id,offset})).content[0]!.text);
      expect(next.text.length).toBeGreaterThan(0);
      joined+=next.text;
      if(next.nextOffset!=null)expect(next.nextOffset).toBeGreaterThan(offset);
      offset=next.nextOffset;
    }
    expect(joined).toBe(original);
    await expect(execute("call", { id: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow("不属于当前对话");

    const inputs = new MintBotInputs(path.join(dir, "db"), "generation", store.readAllSync);
    inputs.accept({ id: "request", text: "", files: [selected] });
    expect(inputs.claimNext()?.files[0]).toMatchObject({ pastedTextId: selected.id });
    inputs.finish("request", "done");
    expect(new MintBotInputs(path.join(dir, "db"), "generation", store.readAllSync).originalRequest("request")?.text).toBe(original);
    expect(inputs.rememberTaskRequest({ id: "follow-up", taskId: "task", runId: "run", originRequestId: "request" })?.text).toBe(original);
    expect(inputs.originalRequest("follow-up")?.text).toBe(original);
    inputs.accept({ id: "reference", text: "请总结附件", files: [selected] });
    expect(inputs.originalRequest("reference")?.text).toBe("请总结附件");
    const preface = "请按粘贴的要求执行。";
    inputs.accept({ id: "explicit", text: preface, files: [selected] });
    expect(inputs.originalRequest("explicit")?.text).toBe(preface);
    expect(inputs.inputText("explicit")).toBe(preface);
    inputs.clearHistory();
    expect(inputs.originalRequest("request")).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("reopens an earlier visible paste after compaction by its displayed filename", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "em-mibo-paste-compacted-"));
  try {
    const store = createPastedTextStore(dir);
    const original = "历史内容".repeat(1_300);
    const selected = await uploadedPastedAttachment({name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode(original).buffer,pastedText:true}, store);
    const prompt = attachmentPrompt("", [selected]).text;
    const manager = SessionManager.inMemory(dir);
    manager.appendCustomEntry("mintbot-input", "old");
    manager.appendMessage({role:"user",content:prompt,timestamp:1});
    const kept = manager.appendMessage({role:"user",content:"较新的内容",timestamp:2});
    manager.appendCompaction("旧消息已压缩", kept, 10);
    const later = await uploadedPastedAttachment({name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode("后来的附件").buffer,pastedText:true}, store);
    manager.appendCustomEntry("mintbot-input", "later");
    manager.appendMessage({role:"user",content:attachmentPrompt("",[later]).text,timestamp:3});
    expect(manager.buildSessionProjection().messages.some(message => message.role === "user" && message.content === prompt)).toBe(false);
    const positions = new Map([["old", {position:1}], ["later", {position:3}]]);
    const visible = () => pastedHistoryMessages(manager.getBranch(), positions, 2);
    const define = ((tool: unknown) => tool) as Awaited<ReturnType<typeof getDefineToolFn>>;
    const tool = createMintBotPastedTextTool(define, () => [], visible, store);
    const execute = tool.execute as unknown as (id:string,input:unknown)=>Promise<{content:Array<{text:string}>}>;
    const result = await execute("read", {id:selected.name});
    expect(JSON.parse(result.content[0]!.text).text).toBe(original);
    await expect(execute("read", {id:later.name})).rejects.toThrow("不属于当前对话");
    const hidden = createMintBotPastedTextTool(define, () => [], () => pastedHistoryMessages(manager.getBranch(), positions, 0), store);
    const forbidden = hidden.execute as unknown as typeof execute;
    await expect(forbidden("read", {id:selected.name})).rejects.toThrow("不属于当前对话");
  } finally { await rm(dir, {recursive:true,force:true}); }
});
