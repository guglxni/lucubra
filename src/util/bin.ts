/**
 * Resolve command-line tools from fixed system folders, never through PATH.
 *
 * An operator can point LUCUBRA_BIN_<NAME> at an absolute path. The variable
 * name is the tool name uppercased with dashes replaced by underscores.
 */
import { accessSync, constants } from "node:fs";
import { isAbsolute, join } from "node:path";

export const SYSTEM_BIN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin", "/home/linuxbrew/.linuxbrew/bin"] as const;

const cache = new Map<string, string>();

function envNameFor(name: string): string {
  return `LUCUBRA_BIN_${name.replace(/-/g, "_").toUpperCase()}`;
}

/** First existing executable for `name` in the fixed system folders, cached. */
export function systemBin(name: string): string {
  const envName = envNameFor(name);
  const override = process.env[envName];
  if (override !== undefined) {
    if (!isAbsolute(override)) {
      throw new Error(
        `${envName} for ${name} must be an absolute path, got ${JSON.stringify(override)}; ` +
          `system folders searched: ${SYSTEM_BIN_DIRS.join(", ")}`,
      );
    }
    return override;
  }
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  for (const dir of SYSTEM_BIN_DIRS) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      cache.set(name, candidate);
      return candidate;
    } catch {
      // Try the next fixed folder.
    }
  }
  throw new Error(`could not find ${name} in ${SYSTEM_BIN_DIRS.join(", ")}; set ${envName} to an absolute path`);
}
