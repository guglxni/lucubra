import { sep } from "node:path";

/** Drop the checkout's folder from a path, so signed statements never carry a machine's own paths. */
export function repoPath(path: string, root?: string): string {
  const prefix = root ? (root.endsWith(sep) ? root : root + sep) : "";
  return prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
}
