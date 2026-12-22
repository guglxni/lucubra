/**
 * Confine command-line paths to folders the operator allows.
 *
 * A path is resolved through the nearest existing parent, so a symlink cannot
 * escape and a file that does not exist yet can still be checked. The allowed
 * roots are the working directory, ~/.lucubra, the system temp folder and the
 * entries of LUCUBRA_ALLOWED_ROOTS. Existing roots are compared by real path.
 */
import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const ALLOWED_ROOTS_ENV = "LUCUBRA_ALLOWED_ROOTS";

const MAX_SYMLINKS = 40;

/**
 * Real path of the nearest existing parent joined with the missing tail. A
 * symlink is resolved even when its target does not exist yet, so a dangling
 * symlink cannot be used to create a file outside the allowed roots.
 */
function realPathAllowMissing(path: string, links = 0): string {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
      const parent = dirname(current);
      if (parent === current) return join(current, ...tail);
      tail.unshift(basename(current));
      current = parent;
      continue;
    }
    if (stat.isSymbolicLink()) {
      if (links >= MAX_SYMLINKS) throw new Error(`too many symbolic links while resolving ${path}`);
      const target = readlinkSync(current);
      const resolvedTarget = isAbsolute(target) ? resolve(target) : resolve(dirname(current), target);
      return realPathAllowMissing(join(resolvedTarget, ...tail), links + 1);
    }
    return join(realpathSync(current), ...tail);
  }
}

function rootsMessage(roots: readonly string[]): string {
  const list = roots.length ? roots.join(", ") : "(none)";
  return `allowed roots: ${list}; set ${ALLOWED_ROOTS_ENV} (separated by ${JSON.stringify(delimiter)}) to allow another folder`;
}

interface AllowedRoot { given: string; real: string }

function rootEntries(): AllowedRoot[] {
  const candidates = [process.cwd(), join(homedir(), ".lucubra"), tmpdir()];
  const extra = process.env[ALLOWED_ROOTS_ENV];
  if (extra) candidates.push(...extra.split(delimiter));
  const entries: AllowedRoot[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isDirectory()) continue;
      entries.push({ given: resolve(candidate), real });
    } catch {
      // A folder that does not exist is not an allowed root.
    }
  }
  return entries;
}

/** Real paths of the existing folders a command-line path may live under. */
export function allowedRoots(): string[] {
  return [...new Set(rootEntries().map((r) => r.real))];
}

const prefixOf = (folder: string): string => (folder.endsWith(sep) ? folder : folder + sep);

/**
 * Resolve `value` and refuse it when it is outside the allowed roots. The path
 * as written is checked before the file system is touched, then its real path
 * is checked again, so a symlink inside an allowed folder cannot lead out.
 * Returns the real path, or throws an Error naming the option, the allowed
 * roots and LUCUBRA_ALLOWED_ROOTS.
 */
export function confinePath(value: string, label: string): string {
  const roots = rootEntries();
  if (value.includes("\0")) {
    throw new Error(`refused ${label} ${JSON.stringify(value)}: path contains a NUL character; ${rootsMessage(allowedRoots())}`);
  }
  const written = resolve(value);
  for (const root of roots) {
    if (written === root.given || written === root.real) return root.real;
    if (written.startsWith(prefixOf(root.given)) || written.startsWith(prefixOf(root.real))) {
      const real = realPathAllowMissing(written);
      for (const target of roots) {
        if (real === target.real) return target.real;
        if (real.startsWith(prefixOf(target.real))) return real;
      }
    }
  }
  throw new Error(`refused ${label} ${JSON.stringify(value)}: it is outside the allowed roots; ${rootsMessage(allowedRoots())}`);
}
