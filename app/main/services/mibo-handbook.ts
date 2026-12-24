import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getResourcesDir } from "../utils/paths";
import type { ToolDefinition } from "./pi-sdk";

// Only shipped articles, never a path supplied by the model. No filesystem scan on startup.
const topic = z.enum(["index", "start", "devices", "projects", "files", "notes", "journal", "research", "reminders", "memory", "personality",
  "voice", "channels", "weixin", "qq", "feishu", "lark", "dingtalk", "wecom", "groups"]);
const request = z.object({ topic: topic.optional() }).strict();

export const miboHandbookTool = {
  name: "mibo_handbook", label: "查阅 MiBo 产品档案",
  description: "按需查本版 MiBo 的功能、设置和操作教程。省略 topic 返回目录；按目录中的文件名（去掉 .md）或平台 ID 读取单篇。文档不代表当前连接状态，管理设备可用 mibo_connection 核对。",
  parameters: { type: "object", additionalProperties: false, properties: { topic: { type: "string", enum: topic.options } } },
  async execute(_id: string, input: unknown, signal?: AbortSignal) {
    const id = request.parse(input).topic ?? "index";
    signal?.throwIfAborted();
    const file = path.join(getResourcesDir(), "prompts", "mibo-handbook", id + ".md");
    const article = await readFile(file, {encoding: "utf8", signal}).catch(error => {
      signal?.throwIfAborted();
      throw new Error("当前主机缺少或无法读取这篇 MiBo 产品档案：" + id, {cause: error});
    });
    return {content: [{type: "text", text: article}], details: {topic: id}};
  },
} satisfies ToolDefinition;
