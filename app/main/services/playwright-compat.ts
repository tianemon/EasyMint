import path from "node:path";
import fs from "node:fs";
import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import { browserArtifactDirectory, emHome } from "../utils/paths";
import { canonicalPolicyPath, isWithin, pathHitsAny, protectedCredentialPaths, protectedTargetsForMode } from "./permission/access-policy";

// The upstream core set includes a tool that executes JavaScript in the Node server
// process. Only page operations are available when the server runs on the host.
const browserTools = new Set([
  "browser_click", "browser_close", "browser_console_messages", "browser_drag",
  "browser_drop", "browser_emulate_media", "browser_evaluate", "browser_file_upload",
  "browser_fill_form", "browser_find", "browser_handle_dialog", "browser_hover",
  "browser_navigate", "browser_navigate_back", "browser_network_request", "browser_network_requests",
  "browser_press_key", "browser_resize", "browser_select_option", "browser_snapshot",
  "browser_tabs", "browser_take_screenshot", "browser_type", "browser_wait_for",
]);

function isBrowserTool(tool: unknown): tool is { name: string; arguments?: unknown } {
  return tool !== null && typeof tool === "object" && "name" in tool
    && typeof tool.name === "string" && browserTools.has(tool.name);
}

export function filterPlaywrightBrowserTools(message: JsonRpcMessage): JsonRpcMessage {
  if (!("result" in message)) return message;
  const result = message.result;
  if (result === null || typeof result !== "object" || !("tools" in result) || !Array.isArray(result.tools)) return message;
  return { ...message, result: { ...result, tools: result.tools.filter(isBrowserTool) } };
}

export function authorizeBrowserPath(requested: string, workspace: string, writing: boolean): string {
  // Playwright resolves these arguments relative to the project. Give it the
  // same resolved name that EM authorized, including existing symlink targets.
  const absolute = path.resolve(workspace, requested);
  if (process.platform === "win32") {
    const segments = absolute.slice(path.parse(absolute).root.length).split(path.sep);
    if (segments.some(segment => /[:]|[ .]$/.test(segment))) {
      throw new Error("浏览器兼容模式需要明确的 Windows 文件路径。");
    }
  }
  const target = canonicalPolicyPath(absolute, workspace);
  const protectedPaths = writing ? protectedTargetsForMode("standard", workspace) : protectedCredentialPaths();
  if (!isWithin(workspace, target) || pathHitsAny(target, protectedPaths, workspace)) {
    throw new Error(writing ? "标准模式拒绝写入该浏览器输出路径。" : "标准模式拒绝读取该浏览器上传路径。");
  }
  return target;
}

export function authorizePlaywrightCall(message: JsonRpcMessage, workspace: string): JsonRpcMessage {
  if (!("method" in message) || message.method !== "tools/call") return message;
  const params = message.params;
  if (!isBrowserTool(params)) throw new Error("浏览器兼容模式仅允许页面操作工具。");
  const args = params.arguments;
  if (!args || typeof args !== "object") return message;
  const checked = { ...args } as Record<string, unknown>;
  if (typeof checked.filename === "string" && checked.filename) {
    checked.filename = authorizeBrowserPath(checked.filename, workspace, true);
  }
  if ((params.name === "browser_file_upload" || params.name === "browser_drop") && Array.isArray(checked.paths)) {
    checked.paths = checked.paths.map(file => typeof file === "string" ? authorizeBrowserPath(file, workspace, false) : file);
  }
  return { ...message, params: { ...params, arguments: checked } };
}

export function createPlaywrightPrivateDirectory(): string {
  const home = fs.realpathSync.native(emHome());
  const parent = path.join(home, path.basename(browserArtifactDirectory()));
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (path.relative(parent, fs.realpathSync.native(parent)) !== "") {
    throw new Error("浏览器暂存目录不能重定向到 EasyMint 数据目录外。");
  }
  return fs.mkdtempSync(path.join(parent, "easymint-playwright-"));
}

type BrowserFile = { projectFile: string; privateFile: string };

export interface PlaywrightFiles {
  directory: string;
  inputs: BrowserFile[];
  output?: BrowserFile;
}

/** Give the native browser only filenames in the per-connection private area. */
export async function stagePlaywrightFiles(
  message: JsonRpcMessage, directory: string,
  readProjectFile: (projectFile: string, privateFile: string) => Promise<void>,
): Promise<{ message: JsonRpcMessage; files?: PlaywrightFiles }> {
  if (!("method" in message) || message.method !== "tools/call" || !isBrowserTool(message.params)) return { message };
  const args = message.params.arguments as { filename?: unknown; paths?: unknown } | undefined;
  if (!args) return { message };
  const filename = typeof args.filename === "string" && args.filename ? args.filename : undefined;
  const inputs = (message.params.name === "browser_file_upload" || message.params.name === "browser_drop") && Array.isArray(args.paths)
    ? args.paths : [];
  if (!filename && !inputs.length) return { message };
  if (!("id" in message)) throw new Error("浏览器文件操作需要可追踪的工具调用。");
  const transfer = await fs.promises.mkdtemp(path.join(directory, "files-"));
  try {
    const rewritten = { ...args };
    const uploads: BrowserFile[] = [];
    if (inputs.length) {
      for (const input of inputs) {
        if (typeof input !== "string") throw new Error("浏览器上传路径必须是文件名。");
        const folder = await fs.promises.mkdtemp(path.join(transfer, "upload-"));
        const privateFile = path.join(folder, path.basename(input));
        await readProjectFile(input, privateFile);
        uploads.push({ projectFile: input, privateFile });
      }
      rewritten.paths = uploads.map(file => file.privateFile);
    }
    const output = filename ? { projectFile: filename, privateFile: path.join(transfer, path.basename(filename)) } : undefined;
    if (output) rewritten.filename = output.privateFile;
    return { message: { ...message, params: { ...message.params, arguments: rewritten } }, files: { directory: transfer, inputs: uploads, output } };
  } catch (error) {
    await fs.promises.rm(transfer, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export function replacePlaywrightFileLinks(
  message: JsonRpcMessage, files: PlaywrightFiles, workspace: string,
): JsonRpcMessage {
  if (!("result" in message)) return message;
  const result = message.result;
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return message;
  const nameInProject = (file: string) => {
    const rel = path.relative(workspace, file);
    return path.dirname(rel) === "." && !rel.startsWith(".") ? "./" + rel : rel;
  };
  const links = files.inputs.map(file => ({ from: file.privateFile, to: file.projectFile }));
  if (files.output) links.push({ from: nameInProject(files.output.privateFile), to: nameInProject(files.output.projectFile) });
  const escaped = (file: string) => file.replaceAll("\\", "\\\\");
  const content = result.content.map(item => {
    if (item?.type !== "text" || typeof item.text !== "string") return item;
    let text = item.text;
    for (const { from, to } of links) {
      // The tool results can contain both a path link and quoted code.
      text = text.replaceAll(escaped(from), escaped(to)).replaceAll(from, to);
    }
    return { ...item, text };
  });
  return { ...message, result: { ...result, content } };
}
