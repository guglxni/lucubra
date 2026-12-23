import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Finding } from "../src/contracts.ts";
import { tirionRefuterVerdict } from "../src/tirion/refuter.ts";
import { loadConfig, nightDate, today } from "../src/cli/commands.ts";
import { seededApp } from "./helpers/seeded-app.ts";

const REPO = new URL("..", import.meta.url).pathname;
const TARGET = seededApp();

describe("config and dates", () => {
  it("loads the repo's config with a default budget", () => {
    const c = loadConfig(join(REPO, "lucubra.config.json"));
    expect(c.target.routesExport).toBe("routes");
    expect(c.budgetUsd).toBe(4);
    const bare = join(mkdtempSync(join(tmpdir(), "lc-config-")), "c.json");
    writeFileSync(bare, JSON.stringify({ ...c, budgetUsd: undefined }));
    expect(loadConfig(bare).budgetUsd).toBe(2);
    expect(today(new Date("2026-12-22T23:59:00Z"))).toBe("2026-12-22");
    // A night that starts at 1 AM IST and ends at 7:30 AM IST keeps one date.
    expect(nightDate(new Date("2026-12-22T19:30:00Z"))).toBe("2026-12-22");
    expect(nightDate(new Date("2026-12-23T02:00:00Z"))).toBe("2026-12-22");
  });
});

describe("Tirion refuter", () => {
  const f = Finding.parse({ source: "osv", id: "GHSA-35jh-r3h4-6jhm", severity: "7.2", package: { ecosystem: "npm", name: "lodash", version: "4.17.20" } });
  const base = { finding: f, claim: { status: "not_affected", justification: "vulnerable_code_not_in_execute_path", impactStatement: "x", evidenceIds: ["a"] }, repo: "r", baseSha: "a1b2c3d4", targetDir: TARGET, promptsDir: join(REPO, "prompts"), outDir: mkdtempSync(join(tmpdir(), "lc-tr-")), now: () => new Date("2026-12-22T01:00:00Z") };
  const answer = (text: string, code = 0) => async (_c: string, args: string[]) => {
    writeFileSync(args[args.indexOf("--output-last-message") + 1]!, text);
    return { code, stdout: `{"schema_version":1,"outcome":{"status":"${code ? "failed" : "succeeded"}"},"exit_code":${code},"session_id":"s9"}`, stderr: "" };
  };
  it("maps a refutation to reachable and a failure to refute to not_reachable", async () => {
    expect((await tirionRefuterVerdict({ ...base, exec: answer('{"refuted": true, "counterexample": "src/a.ts:3 _[k]", "checked": ["src"]}') })).verdict).toMatchObject({ oracle: "tirion_refuter", kind: "model_judge", verdict: "reachable" });
    expect((await tirionRefuterVerdict({ ...base, exec: answer('{"refuted": false, "counterexample": null, "checked": ["src", "package-lock.json"]}') })).verdict.verdict).toBe("not_reachable");
  });
  it("counts a malformed answer or a failed run as unknown", async () => {
    expect((await tirionRefuterVerdict({ ...base, exec: answer("I think it is fine") })).verdict.verdict).toBe("unknown");
    expect((await tirionRefuterVerdict({ ...base, exec: answer("", 1) })).verdict.verdict).toBe("unknown");
  });
});

describe.skipIf(!existsSync(join(TARGET, "node_modules", "semver")))("lucubra plug-test from the command line", () => {
  it("passes after a SIGKILL inside the record step", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-plug-"));
    for (const p of ["bin", "src", "prompts", "test/fixtures/osv", "lucubra.config.json", "package.json"]) cpSync(join(REPO, p), join(root, p), { recursive: true });
    cpSync(join(TARGET, "src"), join(root, "target-app/src"), { recursive: true });
    for (const f of ["package.json", "package-lock.json"]) cpSync(join(TARGET, f), join(root, "target-app", f));
    symlinkSync(join(TARGET, "node_modules"), join(root, "target-app/node_modules"));
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    writeFileSync(join(root, ".gitignore"), "node_modules\n.omega\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "seed"], { cwd: root });
    const key = join(root, "test.key");
    writeFileSync(key, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
    const r = spawnSync(process.execPath, ["--no-warnings", "bin/lucubra.ts", "plug-test", "--key", key, "--osv-json", "test/fixtures/osv/target-app-seeded.json", "--offline"], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `/nonexistent:${process.env["PATH"]}` } });
    expect(r.stdout).toMatch(/PASS: resumed after SIGKILL, 7 leaves, no duplicates, log verifies/);
    expect(r.status).toBe(0);
    expect(readFileSync(join(root, "runs", `${nightDate()}.jsonl`), "utf8")).toContain("night.resume");
  }, 240_000);
});
