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

/** Real paths of the existing folders a command-line path may live under. */
export function allowedRoots(): string[] {
  const candidates = [process.cwd(), join(homedir(), ".lucubra"), tmpdir()];
  const extra = process.env[ALLOWED_ROOTS_ENV];
  if (extra) candidates.push(...extra.split(delimiter));
  const roots: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isDirectory()) continue;
      if (!roots.includes(real)) roots.push(real);
    } catch {
      // A folder that does not exist is not an allowed root.
    }
  }
  return roots;
}

/**
 * Resolve `value` and refuse it when it is outside the allowed roots. Returns
 * the checked real path, or throws an Error naming the option, the allowed
 * roots and LUCUBRA_ALLOWED_ROOTS.
 */
export function confinePath(value: string, label: string): string {
  const roots = allowedRoots();
  if (value.includes("\0")) {
    throw new Error(`refused ${label} ${JSON.stringify(value)}: path contains a NUL character; ${rootsMessage(roots)}`);
  }
  const real = realPathAllowMissing(resolve(value));
  let allowed = false;
  for (const base of roots) {
    if (base === sep) {
      if (real.startsWith(sep)) {
        allowed = true;
        break;
      }
      continue;
    }
    if (!(real === base || real.startsWith(base + sep))) continue;
    allowed = true;
    break;
  }
  if (!allowed) {
    throw new Error(`refused ${label} ${JSON.stringify(value)}: ${real} is outside the allowed roots; ${rootsMessage(roots)}`);
  }
  return real;
}