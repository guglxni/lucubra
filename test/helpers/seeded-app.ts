import { cpSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const REPO = new URL("../..", import.meta.url).pathname;

/**
 * The demo app as it was seeded, with semver 7.5.1, in a scratch folder. The
 * live target-app gets upgraded when a person merges a Lucubra pull request,
 * so tests that need the vulnerable version must not read it from there.
 * `npm run setup:target` installs the pinned packages.
 */
export function seededApp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lc-seeded-")));
  const live = join(REPO, "target-app");
  const pinned = join(REPO, "test/fixtures/seeded-app");
  cpSync(join(live, "src"), join(dir, "src"), { recursive: true });
  // The label route was added later, to flip an answer during a night. The seeded app does not have it.
  writeFileSync(join(dir, "src/label.ts"), "export const labelRoutes = () => ({});\n");
  // Tests written for a merged upgrade (GHSA-*.test.ts) fail on the old version by design; the label test needs its route.
  const later = (name: string) => name.startsWith("GHSA-") || name === "label.test.ts";
  cpSync(join(live, "test"), join(dir, "test"), { recursive: true, filter: (path) => !later(basename(path)) });
  for (const f of ["package.json", "package-lock.json"]) cpSync(join(pinned, f), join(dir, f));
  if (existsSync(join(pinned, "node_modules"))) cpSync(join(pinned, "node_modules"), join(dir, "node_modules"), { recursive: true });
  return dir;
}
