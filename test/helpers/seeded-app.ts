import { cpSync, existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = new URL("../..", import.meta.url).pathname;

/**
 * The demo app as it was seeded, with semver 7.5.1, in a scratch folder. The
 * live target-app changes: upgrades get merged, and routes get added to test a
 * night. So tests that need the seeded app read this copy, source included.
 * `npm run setup:target` installs the pinned packages.
 */
export function seededApp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lc-seeded-")));
  const pinned = join(REPO, "test/fixtures/seeded-app");
  cpSync(join(pinned, "src"), join(dir, "src"), { recursive: true });
  // Stored under another name so Vitest does not also run it inside the fixture.
  cpSync(join(pinned, "test/routes.seeded.ts"), join(dir, "test/routes.test.ts"));
  for (const f of ["package.json", "package-lock.json"]) cpSync(join(pinned, f), join(dir, f));
  if (existsSync(join(pinned, "node_modules"))) cpSync(join(pinned, "node_modules"), join(dir, "node_modules"), { recursive: true });
  return dir;
}
