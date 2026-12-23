import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { groupReferenceLimits } from "../../../shared/mibo-group-resources";
import { submitGroupFeedback } from "./group-feedback";
import { groupReferenceIds, readGroupReference, searchGroupReferences, uploadGroupReference } from "./group-references";
import { MiBoChannelManager } from "./manager";
import { ChannelStore } from "./storage";
import type { ChannelOptions, ChannelTransport } from "./types";

const owner = { clientId: "desktop", canManage: () => true };
const other = { clientId: "guest", canManage: () => false };
const rootPaths: string[] = [];
const managers: MiBoChannelManager[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.close();
  for (const root of rootPaths.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "group-reference-fixture-"));
  rootPaths.push(root);
  const instanceId = randomUUID();
  const store = new ChannelStore(root, instanceId);
  const answer = vi.fn(async () => "unused");
  const start = vi.fn((options: ChannelOptions) => new Promise<void>(resolve =>
    options.signal.addEventListener("abort", () => resolve(), { once: true })));
  const transport: ChannelTransport = { id: "qq", name: "QQ", description: "", supportsGroups: true,
    fields: [{ key: "appId", label: "App", secret: false, required: true }], start };
  function create() {
    const manager = new MiBoChannelManager(root, instanceId, [transport], answer, vi.fn(), vi.fn());
    manager.start();
    managers.push(manager);
    return manager;
  }
  const manager = create();
  const config = { instanceId, id: "qq", revision: 0, enabled: true, values: { appId: "test" }, allowedSenders: [] };
  manager.save(config, owner);
  const discover = (groupId: string) => start.mock.lastCall![0].receive({
    direct: false, groupId, senderId: "user", peerId: "group:" + groupId, externalId: randomUUID(), text: "test", reply: vi.fn(),
  });
  const target = { instanceId, id: "qq", revision: 1, groupId: "room-A" };
  const ref = { channel: "qq", account: store.read(transport).account!, groupId: "room-A" };
  const upload = { ...target, action: "upload", name: "服务 FAQ.md", text: "问：怎么退货？\n答：用原包装寄回。\nNo online returns." };
  return { manager, config, create, discover, answer, target, store, ref, upload };
}

it("accepts only bounded, manager-selected text in a verified group and returns metadata, not the body", async () => {
  const { manager, discover, store, ref, upload, answer } = fixture();
  expect(() => manager.groupResources(upload, owner)).toThrow("已知群");
  await discover("room-A");
  expect(() => manager.groupResources(upload, other)).toThrow("管理");
  for (const patch of [{ instanceId: randomUUID() }, { revision: 0 }, { account: "injected" }, { path: "/etc/hosts" },
    { name: "evil\\text.md" }, { name: "../file.txt" }, { name: "data.pdf" }, { name: "file\u202etxt.md" },
    { text: "\u0000" }, { text: "   " }, { text: "字".repeat(50000) }]) {
    expect(() => manager.groupResources({ ...upload, ...patch }, owner)).toThrow();
  }
  expect(groupReferenceIds(store, ref.channel, ref.account)).toEqual([]);
  const view = manager.groupResources(upload, owner);
  expect(view.references).toEqual([{ id: expect.any(String), name: upload.name, bytes: Buffer.byteLength(upload.text) }]);
  expect(JSON.stringify([view, manager.read(owner)])).not.toContain("原包装");
  expect(() => manager.groupResources({ ...upload, text: "replace" }, owner)).toThrow();
  expect(searchGroupReferences(store, ref, "怎么退货")).toMatchObject([{ name: upload.name, excerpt: upload.text }]);
  expect(searchGroupReferences(store, ref, "退货的流程是什么？")).toHaveLength(1);
  expect(searchGroupReferences(store, ref, "RETURNS")).toHaveLength(1);
  expect(searchGroupReferences(store, ref, "没有匹配")).toEqual([]);
  expect(answer).toHaveBeenCalledTimes(1); // The genuine QQ group @ is independent of the private allowlist.
});

it("isolates room, channel and bot; scoped resources survive a reset and can be explicitly removed after restart", async () => {
  const { manager, discover, create, store, ref, target, upload, config } = fixture();
  await discover("room-A"); await discover("room-B");
  const document = manager.groupResources(upload, owner).references[0]!;
  const note = { id: randomUUID(), text: "private to manager", createdAt: 100, sender: "alias" };
  expect(submitGroupFeedback(store, ref, note)).toBe(true);
  const list = { ...target, action: "list" };
  const remove = { ...target, action: "delete-reference", itemId: document.id, confirmed: true };
  const removeNote = { ...remove, action: "delete-feedback", itemId: note.id };
  expect(() => manager.groupResources(list, other)).toThrow();
  for (const request of [remove, removeNote]) {
    expect(() => manager.groupResources({ ...request, groupId: "room-B" }, owner)).toThrow();
    expect(() => manager.groupResources({ ...request, confirmed: false }, owner)).toThrow();
    expect(() => manager.groupResources(request, other)).toThrow();
  }
  for (const patch of [{ channel: "feishu" }, { account: randomUUID() }, { groupId: "room-B" }]) {
    expect(searchGroupReferences(store, { ...ref, ...patch }, "退货")).toEqual([]);
  }
  expect(manager.groupResources({ ...list, groupId: "room-B" }, owner)).toMatchObject({ references: [], feedback: [] });
  manager.clearHistory({ ...target, confirmed: true }, owner);
  await manager.close();
  const restarted = create();
  expect(restarted.groupResources(list, owner)).toMatchObject({ references: [document], feedback: [note] });
  expect(restarted.groupResources(remove, owner)).toMatchObject({ references: [], feedback: [note] });
  expect(searchGroupReferences(store, ref, "退货")).toEqual([]);
  expect(restarted.groupResources(removeNote, owner)).toMatchObject({ references: [], feedback: [] });
  await discover("room-A");
  restarted.groupResources(upload, owner);
  restarted.save({ ...config, revision: 1, values: { appId: "new" } }, owner);
  await discover("room-A");
  expect(() => restarted.groupResources(list, owner)).toThrow();
  expect(restarted.groupResources({ ...list, revision: 2 }, owner)).toMatchObject({ references: [], feedback: [] });
});

it("caps the number of documents and limits excerpts even in a long document with repeated matches", () => {
  const { store, ref } = fixture();
  const text = ("z".repeat(359) + "一个打折问题\n问：分期支付？\n答：不支持\n").repeat(20);
  for (let i = 0; i < groupReferenceLimits.files; i++) uploadGroupReference(store, ref, i + ".txt", text);
  expect(() => uploadGroupReference(store, ref, "extra.txt", text)).toThrow();
  const hits = searchGroupReferences(store, ref, "分期支付");
  expect(hits.length).toBeGreaterThan(4);
  expect(searchGroupReferences(store,ref,"分期支付",2)).toEqual(hits.slice(0,2));
  expect(readGroupReference(store,ref,hits[0]!.documentId)?.text).toEqual(text);
  expect(readGroupReference(store,{...ref,groupId:"other"},hits[0]!.documentId)).toBeUndefined();
  for (const { excerpt } of hits) {
    expect(excerpt).toContain("分期支付");
    expect(excerpt.length).toBeLessThanOrEqual(520);
  }
});

it("finds complete long phrases and terms beyond the previous keyword cutoff",()=>{
  const {store,ref}=fixture();
  const phrase="资料".repeat(300)+"终点";
  uploadGroupReference(store,ref,"long.txt","首".repeat(333)+phrase+" tailword");
  expect(searchGroupReferences(store,ref,phrase)[0]?.excerpt).toContain(phrase);
  expect(searchGroupReferences(store,ref,Array.from({length:30},(_,i)=>"word"+i).join(" ")+" tailword")).not.toHaveLength(0);
});
