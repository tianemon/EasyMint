import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { miboHandbookTool, easymintHandbookTool } from "./mibo-handbook";
import { personalTransports } from "./mibo-channels/personal-transports";
import { enterpriseTransports } from "./mibo-channels/enterprise-transports";

vi.mock("../utils/paths", () => ({getResourcesDir: () => path.resolve("resources")}));

async function read(topic?: string) {
  const result = await miboHandbookTool.execute("test", topic === undefined ? {} : {topic});
  expect(result.content).toHaveLength(1);
  const part = result.content[0];
  if (part.type !== "text") throw new Error("Expected a Markdown article");
  return part.text;
}

it("keeps the on-demand catalog, article links and shipped files in sync", async () => {
  const index = await read();
  const topics = miboHandbookTool.parameters.properties.topic.enum;
  const links = (text: string) => Array.from(text.matchAll(/\]\(([^)]+)\.md\)/g), m => m[1]);
  expect(["index", ...links(index)].sort()).toEqual([...topics].sort());
  expect(readdirSync("resources/prompts/mibo-handbook").sort()).toEqual(topics.map(id => id+".md").sort());
  expect(index).not.toContain("im.message.receive_v1");
  for (const id of topics) {
    const article = await read(id);
    expect(article).toMatch(/^# /);
    for (const link of links(article)) expect(topics).toContain(link);
  }
});

it("covers every transport and the credential labels of its current adapter", async () => {
  for (const transport of [...personalTransports, ...enterpriseTransports]) {
    const article = await read(transport.id);
    expect(article).toContain(transport.name);
    for (const field of transport.fields) if (field.required) expect(article).toContain(field.label);
    if (transport.id === "qq") {
      expect(article).toContain("六位数字验证码");
      expect(article).toContain("手机 QQ 私聊机器人");
      expect(article).toContain("一分钟有效");
      expect(article).toContain("无需再确认");
      expect(article).not.toContain("确认是本人，接入主会话");
    } else {
      expect(article).toMatch(transport.id === "weixin" ? /直接接入主会话/u : /(?:这是我的账号|确认是本人)，接入主会话/u);
    }
    expect(article).not.toContain("主会话」并保存");
  }
});

it("rejects arbitrary documents, extra fields and cancelled reads", async () => {
  for (const input of [{topic: "../mibo-main"}, {topic:"index", path: "/etc/passwd"}, {topic:"unknown"}]) {
    await expect(miboHandbookTool.execute("test", input)).rejects.toThrow();
  }
  await expect(miboHandbookTool.execute("test", {}, AbortSignal.abort())).rejects.toThrow();
});

it("reads the desktop index, searches across products and reuses the shipped MiBo article", async () => {
  const get = async (input: unknown) => (await easymintHandbookTool.execute("test",input)).content[0]!.text;
  const index = await get({});
  const ids = Array.from(index.matchAll(/\]\(([^)]+)\.md\)/g), m => m[1]);
  expect(["index", ...ids].sort()).toEqual(readdirSync("resources/prompts/easymint-handbook").map(name => name.slice(0,-3)).sort());
  for (const topic of ids) expect(await get({topic})).toMatch(/^# .+\n\n.+/);
  expect(await get({topic:"mibo.weixin"})).toBe(await read("weixin"));
  expect(await get({query:"工作目录"})).toContain("projects");
  expect(await get({query:"微信"})).toContain("mibo.");
  await expect(get({topic:"../outside"})).rejects.toThrow();
});
