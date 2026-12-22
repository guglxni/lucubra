/**
 * Which public functions of a package reach the vulnerable code, per advisory.
 * OSV records rarely name functions, so this table is curated by hand from the
 * advisory text. An advisory with no entry gets no symbols, and its oracles
 * answer "unknown", which keeps it under_investigation instead of guessing.
 */
export interface AdvisorySymbols {
  package: string;
  /** Exported names whose call reaches the vulnerable code. "default" means calling the module itself. */
  entryPoints: string[];
  source: string;
}

export const ADVISORY_SYMBOLS: Record<string, AdvisorySymbols> = {
  // CVE-2021-23337: command injection through template's variable option.
  "GHSA-35jh-r3h4-6jhm": { package: "lodash", entryPoints: ["template"], source: "GitHub advisory: Command Injection in lodash (template)" },
  // CVE-2026-4800: code injection through template's imports key names.
  "GHSA-r5fr-rjxr-66jc": { package: "lodash", entryPoints: ["template"], source: "GitLab advisory CVE-2026-4800: affects _.template" },
  // CVE-2020-28500: ReDoS in toNumber, trim and trimEnd.
  "GHSA-29mw-wpgm-hmr9": { package: "lodash", entryPoints: ["toNumber", "trim", "trimEnd"], source: "GitHub advisory: ReDoS in lodash toNumber, trim, trimEnd" },
  // CVE-2025-13465: prototype pollution in _.unset, _.omit and _.pullAt.
  "GHSA-xxjr-mmjv-4gpg": { package: "lodash", entryPoints: ["unset", "omit", "pullAt"], source: "GitHub advisory: prototype pollution in _.unset, _.omit and _.pullAt (CVE-2025-13465)" },
  // CVE-2022-25883: ReDoS in new Range; every public function that parses a range string reaches it.
  "GHSA-c2qf-rxjj-qqgw": {
    package: "semver",
    entryPoints: ["Range", "satisfies", "validRange", "maxSatisfying", "minSatisfying", "minVersion", "gtr", "ltr", "outside", "intersects", "simplifyRange", "subset", "toComparators"],
    source: "GitHub advisory: semver ReDoS via new Range (CVE-2022-25883)",
  },
  // CVE-2026-137201: ReDoS in range parsing, reached through the same public functions.
  "GHSA-rfgr-cjwv-66j6": {
    package: "semver",
    entryPoints: ["Range", "satisfies", "validRange", "maxSatisfying", "minSatisfying", "minVersion", "gtr", "ltr", "outside", "intersects", "simplifyRange", "subset", "toComparators"],
    source: "GitHub advisory: semver ReDoS in range parsing (CVE-2026-137201)",
  },
  // CVE-2021-44906: prototype pollution in the argument parser itself.
  "GHSA-xvch-5gv4-984h": { package: "minimist", entryPoints: ["default"], source: "GitHub advisory: Prototype Pollution in minimist" },
};

export function symbolsFor(advisoryId: string, aliases: readonly string[] = []): AdvisorySymbols | null {
  for (const id of [advisoryId, ...aliases]) {
    const hit = ADVISORY_SYMBOLS[id];
    if (hit) return hit;
  }
  return null;
}
