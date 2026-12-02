import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { assetFormat } from "../../shared/chat-assets";
import { isWithin, protectedCredentialPaths, pathHitsAny } from "./permission/access-policy";
import { resolveHome } from "../utils/paths";

export async function resolveAssetFile(
  root: string,
  input: string,
): Promise<{ file: string; inside: boolean }> {
  if (!input || input.includes("\0") || !assetFormat(input)) throw new Error("Unsupported file type");
  const base = await realpath(root);
  const requested = path.resolve(base, resolveHome(input));
  const file = await realpath(requested);
  if (
    pathHitsAny(file, protectedCredentialPaths(), base) ||
    !assetFormat(file) ||
    !(await stat(file)).isFile()
  ) {
    throw new Error("File is unavailable");
  }
  // Always use the type of the resolved object, including for default system application actions.
  if (assetFormat(requested)?.[1] !== assetFormat(file)?.[1]) throw new Error("File type changed");
  return { file, inside: isWithin(base, file) };
}
