import { checkComponents } from "../project-plugins/components";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import { checkTarget, type PackageTarget, checkProject, digest, project, splitEntry, type Artifact, type Project, type SkillEntry } from "./schema";
import { pageHtml } from "./web";

function npmPath() {
  const bin = path.dirname(process.execPath);
  const candidates = [
    process.env.EASYMINT_MIBO_NPM_CLI,
    process.env.npm_execpath,
    ...["node_modules", "../lib/node_modules", "../share/nodejs", "../libexec/lib/node_modules"].map((dir) =>
      path.resolve(bin, dir, "npm/bin/npm-cli.js"),
    ),
  ];
  return candidates.find((p): p is string => !!p && path.isAbsolute(p) && existsSync(p));
}
export async function environment() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    compiler: (await import("esbuild")).version,
    npm: npmPath() ?? "PATH",
    formats: ["html", "js", "ts", "tsx", "jsx", "cli"],
  };
}
async function dependencies(root: string, signal?: AbortSignal) {
  const npm = npmPath();
  // npm run forwards parent workspace policy via npm_config_allow_scripts.
  // Nested installs reject that env form even with lifecycle scripts disabled.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_config_allow[-_]scripts$/i.test(key)),
  );
  const args = [
    existsSync(path.join(root, "package-lock.json")) ? "ci" : "install",
    "--ignore-scripts",
    "--package-lock=true",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
  ];
  await new Promise<void>((ok, fail) => {
    const proc = spawn(npm ? process.execPath : "npm", npm ? [npm, ...args] : args, {
      cwd: root,
      stdio: ["ignore", "ignore", "pipe"],
      signal,
      windowsHide: true,
      env: { ...env, ...(npm && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    });
    let log = "";
    proc.stderr.on("data", (b) => {
      log += b;
    });
    proc.once("error", fail);
    proc.once("close", (code) => (code === 0 ? ok() : fail(Error("依赖安装失败：" + log))));
  });
}
function hostEntry(source: Project) {
  const code: string[] = [],
    refs: string[] = [];
  for (const [i, op] of source.manifest.operations.entries()) {
    if (!op.entry) continue;
    const { file, fn } = splitEntry(op.entry);
    code.push("import { " + fn + " as op" + i + " } from " + JSON.stringify("./" + file));
    refs.push(JSON.stringify(op.id) + ":op" + i);
  }
  if (source.manifest.service)
    code.push("import * as service from " + JSON.stringify("./" + source.manifest.service), "export {service}");
  if (!code.length) return;
  return [...code, "export const handlers={" + refs.join(",") + "}"].join(";\n");
}
// A portable release is still editable. Its digest verifies the immutable
// payload, not the author's identity. Only install code from a trusted source.
const compiled = z.strictObject({
  format: z.literal(1),
  program: z.string().min(1).optional(),
  pages: z.record(z.string(), z.string().min(1)),
  digest: z.string(),
});
const transport = project.extend({ compiled: compiled.optional() });
function checksum(source: Project, program: string | undefined, pages: Record<string, string>) {
  return digest(JSON.stringify([1, source, program ?? null, pages]));
}
export function portable(a: Artifact) {
  const { source, program, pages } = a;
  return { ...source, compiled: { format: 1, program, pages, digest: checksum(source, program, pages) } };
}
export async function compileProject(
  raw: unknown,
  installDeps: boolean,
  guard: () => void,
  signal?: AbortSignal,
  target:PackageTarget="mibo.personal",
): Promise<Artifact> {
  const { compiled: prebuilt, ...source } = transport.parse(raw),
    { manifest: m, files } = source;
  checkTarget(m,target);
  checkProject(source);
  if(m.components)checkComponents(source);
  const skills: SkillEntry[] = [];
  for (const skill of m.skills) {
    const { parseFrontmatter } = await import("@earendil-works/pi-coding-agent");
    const body = files[skill.entry];
    const { frontmatter } = parseFrontmatter(body);
    const meta = z.object({ name: z.string().min(1), description: z.string().min(1) }).parse(frontmatter);
    skills.push({ ...skill, ...meta, revision: digest(body) });
  }
  const output: Artifact = { manifest: m, source, pages: {}, skills };
  const host = hostEntry(source);
  if (prebuilt) {
    const { program, pages } = prebuilt;
    if (
      !!host !== !!program ||
      Object.keys(pages).length !== m.views.length ||
      m.views.some((v) => !Object.hasOwn(pages, v.id)) ||
      checksum(source, program, pages) !== prebuilt.digest
    )
      throw Error("预构建插件的内容与摘要不一致，请重新导入，修改源码后需重新构建。");
    guard();
    return { ...output, ...(program ? { program } : {}), pages };
  }
  const needsBuild = !!host || m.views.some((v) => !v.entry.match(/\.html?$/i));
  const tmp = await mkdtemp(path.join(tmpdir(), "mibo-build-"));
  try {
    const root = await realpath(tmp);
    signal?.throwIfAborted();
    guard();
    if (needsBuild) {
      for (const [rel, content] of Object.entries(files)) {
        const file = path.join(root, rel);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content, { flag: "wx", mode: 0o600 });
      }
      const npm = files["package.json"] ? JSON.parse(files["package.json"]) : undefined;
      if (npm?.dependencies && Object.keys(npm.dependencies).length) {
        if (!installDeps) throw Error("项目含 npm 依赖，使用 dependencies:true 准备构建环境。");
        guard();
        await dependencies(root, signal);
        source.files["package-lock.json"] = await readFile(path.join(root, "package-lock.json"), "utf-8");
      }
      const { build } = await import("esbuild");
      const bundle = async (entry: string, node: boolean) => {
        guard();
        signal?.throwIfAborted();
        const compiled = await build({
          absWorkingDir: root,
          ...(node
            ? { stdin: { contents: entry, loader: "js" as const, resolveDir: root } }
            : { entryPoints: [entry] }),
          bundle: true,
          platform: node ? "node" : "browser",
          format: node ? "cjs" : "iife",
          target: node ? "node22" : "es2022",
          charset: "utf8",
          logLevel: "silent",
          write: false,
          tsconfigRaw: {},
          outfile: "output.js",
          define: { "process.env.NODE_ENV": '"production"' },
          ...(node
            ? {}
            : npm?.dependencies?.react
              ? { jsx: "automatic" as const }
              : { jsxFactory: "mibo.ui.el", jsxFragment: "mibo.ui.Fragment" }),
          loader: {
            ".svg": "dataurl",
            ".png": "dataurl",
            ".jpg": "dataurl",
            ".jpeg": "dataurl",
            ".webp": "dataurl",
            ".woff2": "dataurl",
          },
          plugins: [
            {
              name: "project-inputs",
              setup(b) {
                b.onLoad({ filter: /.*/, namespace: "file" }, async (args) => {
                  const absolute = await realpath(args.path);
                  if (!absolute.startsWith(root + path.sep)) throw Error("构建只能读取本插件及其已安装的依赖。");
                  return undefined;
                });
              },
            },
          ],
        });
        signal?.throwIfAborted();
        if (compiled.warnings.some((w) => w.id === "import-is-undefined"))
          throw Error(compiled.warnings.map((w) => w.text).join("\n"));
        const js = compiled.outputFiles.find((f) => f.path.endsWith(".js"))?.text;
        if (!js) throw Error("没有生成脚本：" + entry);
        return { js, css: compiled.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "" };
      };
      if (host) output.program = (await bundle(host, true)).js;
      for (const v of m.views) {
        if (/\.html?$/i.test(v.entry)) continue;
        const { js, css } = await bundle(v.entry, false);
        output.pages[v.id] = pageHtml("", css, js, m.targets.includes("easymint.project"));
      }
    }
    for (const v of m.views) if (/\.html?$/i.test(v.entry)) output.pages[v.id] = pageHtml(files[v.entry],"","",m.targets.includes("easymint.project"));
    guard();
    return output;
  } finally {
    await rm(tmp, { force: true, recursive: true });
  }
}
