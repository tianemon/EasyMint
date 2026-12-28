import { z } from "zod";
import type { ToolDefinition } from "../../main/services/pi-sdk";
import type { ReadPrivateFile } from "../../main/services/mibo-agents/files";
import type { LibraryStore } from "./store";
import { categories } from "./model";
export type Snapshot = (name: string, bytes: Buffer, call: string, guard: () => void) => Promise<string>;
const str = { type: "string" },
  num = { type: "integer" },
  bool = { type: "boolean" };
export function libraryTools(
  store: LibraryStore,
  read: ReadPrivateFile,
  snapshot: Snapshot,
  guard: () => void,
): ToolDefinition[] {
  function make(
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    run: (data: Record<string, unknown>, call: string, signal?: AbortSignal) => Promise<unknown>,
  ): ToolDefinition {
    return {
      name: "library_" + name,
      label: "资料库 · " + name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
      executionMode: "sequential",
      async execute(call, raw, signal) {
        guard();
        signal?.throwIfAborted();
        const value = await run(z.record(z.string(), z.unknown()).parse(raw), call, signal);
        return { content: [{ type: "text", text: JSON.stringify(value) }], details: {} };
      },
    };
  }
  const target = { path: str, version: { ...str, description: "目标条目的版本，用于核对文件是否变化" } };
  const base = {
    path: str,
    offset: num,
    limit: num,
    sort: { type: "string", enum: ["name", "modified", "size"] },
    ascending: bool,
  };
  const run =
    (method: string, extra = {}) =>
    (data: Record<string, unknown>, _call: string, signal?: AbortSignal) =>
      store.run({ ...data, ...extra, method }, "agent", () => {
        guard();
        signal?.throwIfAborted();
      });
  return [
    make(
      "list",
      "列资料库相对目录，省略 path 为根，trash 查回收站。返回路径和版本。",
      { ...base, trash: bool },
      [],
      run("list", { recursive: false }),
    ),
    make(
      "search",
      "递归搜资料库文件名。from/until 为修改毫秒时间戳，大小按字节。",
      {
        ...base,
        query: str,
        kind: { type: "string", enum: categories },
        ext: str,
        from: num,
        until: num,
        minSize: num,
        maxSize: num,
      },
      [],
      run("list", { recursive: true }),
    ),
    make(
      "read",
      "读取资料库文件，返回元数据和私有快照 fileId。可解码的 UTF-8 文本同时返回正文，onlyRef=true 省略正文。",
      { ...target, onlyRef: bool },
      ["path"],
      async (raw, call, signal) => {
        const args = z
          .strictObject({ path: z.string(), version: z.string().optional(), onlyRef: z.boolean().optional() })
          .parse(raw);
        const { info, bytes } = await store.read(args.path, args.version);
        const check = () => {
          guard();
          signal?.throwIfAborted();
        };
        check();
        const fileId = await snapshot(info.name, bytes, call, check);
        let text: string | undefined;
        if (!args.onlyRef && !bytes.includes(0))
          try {
            text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
          } catch {
            /* binary */
          }
        return { ...info, fileId, text };
      },
    ),
    make(
      "save",
      "保存资料到 MiBo 资料库。用户明确要求制作的项目外独立成品，如可单独查看的图片、可独立运行的脚本或网页，无需另说“保存”即可入库。项目内文件、临时稿和普通来信附件仅在用户指定保存时入库。fileId 和 text 二选一。返回实际保存路径。",
      { path: { ...str, description: "资料库相对路径。保存文本必填，文件省略时按类型归档" }, fileId: str, text: str },
      [],
      async (raw, _call, signal) => {
        const a = z
          .strictObject({
            path: z.string().min(1).optional(),
            fileId: z.string().optional(),
            text: z.string().optional(),
          })
          .parse(raw);
        if ((a.text === undefined) === (a.fileId === undefined)) throw Error("请选择 fileId 或 text");
        if (!a.path) {
          if (!a.fileId) throw Error("存入文本请指定相对路径。");
          return store.archiveOutput(
            () => read({ fileId: a.fileId }, signal),
            () => {
              guard();
              signal?.throwIfAborted();
            },
          );
        }
        const bytes = a.text !== undefined ? Buffer.from(a.text) : (await read({ fileId: a.fileId }, signal)).bytes;
        return store.save(a.path, bytes, () => {
          guard();
          signal?.throwIfAborted();
        });
      },
    ),
    make("mkdir", "创建资料库相对目录。", { path: str }, ["path"], run("mkdir")),
    make(
      "move",
      "移动或改名至 to 指定的完整相对路径，恢复时传 trashId 代替 path。",
      { ...target, to: str, trashId: str },
      [],
      (d, c, s) => run(d.trashId ? "restore" : "move")(d, c, s),
    ),
    make("delete", "移入资料库回收站，返回 trashId。", target, ["path"], run("delete")),
  ];
}
