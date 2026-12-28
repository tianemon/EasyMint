import type { BigIntStats } from "node:fs";

/** Include file identity and metadata change time even when a restore kept the original mtime. */
export function sessionRevision(s: BigIntStats): string {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
}
