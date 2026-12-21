import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock("./ipc-broadcast", () => ({ broadcast }));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));
vi.mock("./project-design-tool", () => ({ createProjectDesignTool: async () => ({ name: "set_project_design" }) }));
import { createProductTools } from "./builtin-mcp";
import { closeAssetPreviews } from "./asset-preview-service";

import { registerBrowserHost } from "./browser-tools";
const run = vi.fn(async () => ({ text: "已加载", tabId: 8 }));
let dispose: () => void;
let root: string;
beforeEach(() => {
  dispose = registerBrowserHost({ project: () => root, run });
  fs.mkdirSync("temp/tests", { recursive: true });
  root = fs.mkdtempSync(path.resolve("temp/tests/prototype-tool-"));
});
afterEach(async () => {
  dispose();
  await closeAssetPreviews();
  fs.rmSync(root, { recursive: true, force: true });
  vi.clearAllMocks();
});
function write(relative: string, text: string): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
  return file;
}
async function preview(input: { path?: string; url?: string } = {}) {
  const tool = (await createProductTools(root)).find(tool => tool.name === "show_prototype")!;
  return tool.execute("preview", input, new AbortController().signal, undefined, { sessionManager: { getSessionId: () => "owner" } } as never);
}
it.each(["prototype/index.html", ".easymint/design/showcase.html", ".easymint/design/gallery.html"])("returns a working default link for %s and requests an internal browser preview", async file => {
  write(file, "default preview");
  const result = await preview();
  const text = result.content.find(item => item.type === "text");
  expect(text?.type).toBe("text");
  const url = text?.type === "text" ? /\]\((http[^)]+)\)/.exec(text.text)?.[1] : undefined;
  expect(url).toBeDefined();
  expect(await (await fetch(url!)).text()).toBe("default preview");
  expect(run).toHaveBeenCalledExactlyOnceWith("owner", { action: "open", url }, undefined, expect.any(AbortSignal));
  expect(broadcast).not.toHaveBeenCalled();
});
it("opens the selected scene and serves its styles and runtime from the same project without bulk-seeding optional outputs", async () => {
  const {saveProjectDesign} = await import("./project-design");
  saveProjectDesign(root, {styleId:"flat"}, undefined, path.resolve("resources"));
  const result = await preview();
  const {url} = result.details as {url:string};
  expect(new URL(url).pathname).toBe("/.easymint/design/showcase.html");
  const page = await (await fetch(url)).text();
  expect(page).toContain('data-style="flat"');
  for (const [file, type] of [["components.css","text/css"],["theme.css","text/css"],["runtime.js","text/javascript"]]) {
    const response = await fetch(new URL(file!,url));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(type);
    expect((await response.text()).length).toBeGreaterThan(100);
  }
  for (const name of ["templates","gallery.html","export-web.html","export-mobile.html"]) {
    expect(fs.existsSync(path.join(root,".easymint/design",name))).toBe(false);
  }
});
it("uses the supplied HTML page instead of an unrelated default prototype", async () => {
  write("prototype/index.html", "old");
  const filePath = write("app/index.html", "actual preview");
  const result = await preview({ path: "app/index.html" });
  expect(result.details).toMatchObject({ filePath });
  const details = result.details as { url: string };
  expect(await (await fetch(details.url)).text()).toBe("actual preview");
});
it("does not claim to open a missing page or fabricate a link", async () => {
  await expect(preview({ path: "missing.html" })).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

it("opens an existing development service in the same project without changing its route", async () => {
  const url = "http://localhost:5173/app?q=1#demo";
  expect((await preview({url})).details).toEqual({url,tabId:8});
  expect(run).toHaveBeenCalledExactlyOnceWith("owner", { action: "open", url }, undefined, expect.any(AbortSignal));
  expect(broadcast).not.toHaveBeenCalled();
});
it.each(["file:///etc/hosts", "https://external.example/", "http://localhost.example/", "http://user@127.0.0.1/"])("rejects non-local or credential-bearing preview target %s", async url => {
  await expect(preview({url})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

it("does not claim delivery when the workspace is closed", async () => {
  dispose();
  await expect(preview({ url: "http://localhost:5173/" })).rejects.toThrow("项目窗口");
  expect(run).not.toHaveBeenCalled();
});

it("opens an SVG in the current agent session with its native content type",async()=>{
  write("images/图 #1.svg",'<svg xmlns="http://www.w3.org/2000/svg"/>');
  const result=await preview({path:"images/图 #1.svg"});
  const {url}=result.details as {url:string};
  expect(run).toHaveBeenCalledExactlyOnceWith("owner",{action:"open",url},undefined,expect.any(AbortSignal));
  expect((await fetch(url)).headers.get("content-type")).toBe("image/svg+xml");
});
