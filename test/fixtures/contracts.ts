export const BASE = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
export const SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export const validFinding = {
  source: "osv",
  id: "GHSA-r5fr-rjxr-66jc",
  aliases: ["CVE-2026-4800"],
  rule: "CWE-94",
  severity: "HIGH",
  package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
  fixedVersion: "4.18.0",
  vulnerableSymbols: ["lodash.template"],
};

export const validVerdict = {
  oracle: "jelly",
  kind: "static_analysis",
  verdict: "not_reachable",
  evidenceRef: "reports/jelly/GHSA-r5fr-rjxr-66jc.json",
  detail: "no call path from entry points to lodash.template",
  observedAt: "2026-12-18T22:15:00+05:30",
  baseSha: BASE,
};

export const validTriage = {
  findingId: "GHSA-r5fr-rjxr-66jc",
  action: "assess",
  score: 0.42,
  reasons: ["not in KEV", "EPSS 0.004"],
  idempotencyKey: `lc:GHSA-r5fr-rjxr-66jc:${BASE}`,
};

export const validFix = {
  idempotencyKey: `lc:GHSA-r5fr-rjxr-66jc:${BASE}`,
  branch: "lc/GHSA-r5fr-rjxr-66jc/a1b2c3d",
  tirionSessionId: "sess_123",
  outcome: "upgraded lodash to 4.18.1",
  exitCode: 0,
  usd: 0.31,
  diffSha256: SHA,
};

export const validRung = { rung: "mutation", pass: true, detail: "guard mutant killed", artifactSha256: SHA };
