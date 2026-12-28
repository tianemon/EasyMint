// Standalone authoring uses the very same compiler as the MiBo service. It
// builds a project but never installs or executes it.
import { build } from "esbuild";
import { mkdtemp, rm, symlink, readFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sourceDirectory } from "./mibo-plugin-source.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export async function withCompiler(use, examples) {
  const output = await mkdtemp(join(tmpdir(), "mibo-compiler-"));
  try {
    await symlink(join(root, "node_modules"), join(output, "node_modules"), "junction");
    const outfile = join(output, "compiler.mjs");
    const native = "./app/main/services/mibo-packages/";
    const contents =
      'export * from "' + native + 'build.ts";' + (examples ? "export * from " + JSON.stringify(examples) + ";" : "");
    await build({
      absWorkingDir: root,
      stdin: { contents, resolveDir: root },
      bundle: true,
      packages: "external",
      format: "esm",
      platform: "node",
      outfile,
    });
    return await use(await import(pathToFileURL(outfile).href));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}
async function main() {
  const [file, out] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!file || !out)
    throw Error(
      "Usage: npm run pack:mibo-plugin -- <project directory | project.json> <output.mibo.json> [--dependencies]",
    );
  const src = (await stat(file)).isDirectory()
    ? sourceDirectory(resolve(file))
    : JSON.parse(await readFile(file, "utf8"));
  const bundle = await withCompiler(async ({ compileProject, portable }) =>
    portable(await compileProject(src, process.argv.includes("--dependencies"), () => {})),
  );
  await writeFile(out, JSON.stringify(bundle, null, 2), { flag: "wx", mode: 0o600 });
  console.log(bundle.manifest.id, bundle.manifest.version, bundle.compiled.digest, basename(out));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
