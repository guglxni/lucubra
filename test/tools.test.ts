import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetLedger, usdFromTirionUsage } from "../src/budget.ts";
import { Finding } from "../src/contracts.ts";
import { tirionRefuterVerdict } from "../src/tirion/refuter.ts";
import { fillTemplate, lastJson, runTirion, tirionReady } from "../src/tirion/headless.ts";
import { tirionFix } from "../src/tirion/fixer.ts";
import { grypeScanView, grypeWithVex, vexctlRoundTrip } from "../src/vex/tools.ts";
import { VexDocument } from "../src/vex/openvex.ts";
import type { Exec } from "../src/util/exec.ts";

const fake = (r: Partial<Awaited<ReturnType<Exec>>>): Exec => async () => ({ code: 0, stdout: "", stderr: "", ...r });

describe("Tirion headless", () => {
  it("parses the result-json shape Tirion 0.5 prints, including a failure", async () => {
    const out = mkdtempSync(join(tmpdir(), "lc-tir-"));
    const failed = await runTirion({ prompt: "x", promptName: "p", cwd: out, outDir: out, exec: fake({ code: 1, stdout: '{"schema_version":1,"outcome":{"status":"failed"},"exit_code":1,"exit_classification":"failure","tools":{},"usage":{},"error":"Choose primary credentials"}' }) });
    expect(failed).toMatchObject({ ok: false, exitCode: 1, error: "Choose primary credentials", resumable: false });
    const ok = await runTirion({
      prompt: "x", promptName: "q", cwd: out, outDir: out,
      exec: async (_c, args) => { writeFileSync(args[args.indexOf("--output-last-message") + 1]!, 'done {"refuted": false}'); return { code: 0, stdout: '{"schema_version":1,"outcome":{"status":"succeeded"},"exit_code":0,"session_id":"s1"}', stderr: "" }; },
    });
    expect(ok).toMatchObject({ ok: true, lastMessage: 'done {"refuted": false}' });
    expect(ok.result?.session_id).toBe("s1");
    expect((await runTirion({ prompt: "x", promptName: "r", cwd: out, outDir: out, exec: fake({ code: 75 }) })).resumable).toBe(true);
  });

  it("adds access mode flags only when asked", async () => {
    const out = mkdtempSync(join(tmpdir(), "lc-tir-"));
    const calls: string[][] = [];
    const exec: Exec = async (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: '{"schema_version":1,"outcome":{"status":"succeeded"},"exit_code":0}', stderr: "" };
    };
    await runTirion({ prompt: "x", promptName: "ro", cwd: out, outDir: out, access: "read", exec });
    expect(calls[0]).toEqual([
      "-p", `@${join(out, "ro.md")}`,
      "--cd", out,
      "--format", "result-json",
      "--prompt-permission-mode", "fail-on-ask",
      "--mode", "ask",
      "--deny-tool", "shell",
      "--timeout", "900",
      "--output-last-message", join(out, "ro.last.txt"),
    ]);
    await runTirion({ prompt: "x", promptName: "edit", cwd: out, outDir: out, access: "edit", exec });
    expect(calls[1]).toContain("--deny-tool");
    expect(calls[1]).not.toContain("--mode");
    await runTirion({ prompt: "x", promptName: "plain", cwd: out, outDir: out, exec });
    expect(calls[2]).not.toContain("--mode");
    expect(calls[2]).not.toContain("--deny-tool");
  });

  it("lets the fixer edit with the shell denied and never in ask mode", async () => {
    const out = mkdtempSync(join(tmpdir(), "lc-fix-"));
    let args: string[] = [];
    const exec: Exec = async (_cmd, a) => {
      args = a;
      writeFileSync(a[a.indexOf("--output-last-message") + 1]!, '{"changed": [], "why": "done"}');
      return { code: 0, stdout: '{"schema_version":1,"outcome":{"status":"succeeded"},"exit_code":0,"session_id":"s-fix"}', stderr: "" };
    };
    const result = await tirionFix({
      finding: Finding.parse({ source: "osv", id: "GHSA-x", severity: "HIGH", package: { ecosystem: "npm", name: "lodash", version: "4.17.20" } }),
      repo: "repo",
      baseSha: "a".repeat(40),
      worktree: out,
      targetDir: out,
      branch: "lc/GHSA-x/aaaaaaa",
      packageName: "lodash",
      installedVersion: "4.17.20",
      targetVersion: "4.17.21",
      promptsDir: new URL("../prompts", import.meta.url).pathname,
      outDir: out,
      exec,
    });
    expect(result.ok).toBe(true);
    expect(args).toContain("--deny-tool");
    expect(args).toContain("shell");
    expect(args).not.toContain("--mode");
    expect(args).not.toContain("ask");
    // Edits stay inside the worktree, and anything else that needs approval ends the run.
    expect(args[args.indexOf("--access") + 1]).toBe("workspace");
    expect(args[args.indexOf("--prompt-permission-mode") + 1]).toBe("fail-on-ask");
    expect(args.filter((_, i) => args[i - 1] === "--deny-tool")).toEqual(["shell", "webfetch", "websearch", "vortex_*", "browser_*", "mcp__*"]);
    expect(args).not.toContain("--allow-network");
  });

  it("reads readiness from tirion doctor", async () => {
    const doctor = (status: string, detail: string) => fake({ stdout: JSON.stringify({ data: { checks: [{ name: "config", status: "ok" }, { name: "provider:openai", status, detail }] } }) });
    expect(await tirionReady(doctor("warn", "provider is not configured: Choose primary credentials"))).toMatchObject({ ready: false });
    expect(await tirionReady(doctor("ok", "signed in"))).toMatchObject({ ready: true });
    expect(await tirionReady(fake({ code: null, spawnError: "ENOENT" }))).toEqual({ ready: false, detail: "tirion is not installed" });
  });

  it("fills templates and pulls JSON from a last message", () => {
    expect(fillTemplate("a {{x}} {{y}}", { x: "1" })).toBe("a 1 {{y}}");
    expect(lastJson('Here you go:\n{"refuted": true, "counterexample": "a.ts:3"}')).toEqual({ refuted: true, counterexample: "a.ts:3" });
    expect(() => lastJson("no json")).toThrow();
  });
});

describe("Tirion refuter", () => {
  it("runs in read-only mode with the shell denied", async () => {
    const out = mkdtempSync(join(tmpdir(), "lc-ref-"));
    const f = Finding.parse({ source: "osv", id: "GHSA-35jh-r3h4-6jhm", severity: "7.2", package: { ecosystem: "npm", name: "lodash", version: "4.17.20" } });
    let args: string[] = [];
    const exec: Exec = async (_cmd, a) => {
      args = a;
      writeFileSync(a[a.indexOf("--output-last-message") + 1]!, '{"refuted": false, "counterexample": null, "checked": ["src"]}');
      return { code: 0, stdout: '{"schema_version":1,"outcome":{"status":"succeeded"},"exit_code":0,"session_id":"s1"}', stderr: "" };
    };
    const r = await tirionRefuterVerdict({
      finding: f,
      claim: { status: "not_affected", justification: "vulnerable_code_not_in_execute_path", impactStatement: "x", evidenceIds: ["a"] },
      repo: "r",
      baseSha: "a1b2c3d4",
      targetDir: out,
      promptsDir: new URL("../prompts", import.meta.url).pathname,
      outDir: out,
      now: () => new Date("2026-12-22T01:00:00Z"),
      exec,
    });
    expect(r.verdict.verdict).toBe("not_reachable");
    expect(args).toContain("fail-on-ask");
    const mode = args.indexOf("--mode");
    expect(args.slice(mode, mode + 4)).toEqual(["--mode", "ask", "--deny-tool", "shell"]);
  });
});

describe("vexctl and Grype", () => {
  const doc = VexDocument.parse({
    "@context": "https://openvex.dev/ns/v0.2.0",
    "@id": "https://github.com/guglxni/lucubra/vex/lucubra.openvex.json#2026-12-22",
    author: "Lucubra <lucubra@users.noreply.github.com>",
    timestamp: "2026-12-22T00:00:00Z",
    version: 1,
    statements: [{
      "@id": "lc-stmt:A:a1b2c3d",
      vulnerability: { name: "GHSA-a" },
      timestamp: "2026-12-22T00:00:00Z",
      products: [{ "@id": "pkg:github/guglxni/lucubra-target@a1b2c3d", subcomponents: [{ "@id": "pkg:npm/lodash@4.17.20" }] }],
      status: "not_affected",
      justification: "component_not_present",
    }],
  });
  const file = join(mkdtempSync(join(tmpdir(), "lc-vex-")), "v.json");
  writeFileSync(file, JSON.stringify(doc));

  it("passes when vexctl loads every statement unchanged", async () => {
    expect(await vexctlRoundTrip(file, { exec: fake({ stdout: JSON.stringify(doc) }) })).toMatchObject({ ran: true, ok: true });
    const changed = { statements: [{ ...doc.statements[0], status: "affected" }] };
    expect(await vexctlRoundTrip(file, { exec: fake({ stdout: JSON.stringify(changed) }) })).toMatchObject({ ok: false });
    expect(await vexctlRoundTrip(file, { exec: fake({ code: 1, stderr: "Error: merging documents: parsing" }) })).toMatchObject({ ran: true, ok: false });
    expect(await vexctlRoundTrip(file, { exec: fake({ code: null, spawnError: "ENOENT" }) })).toMatchObject({ ran: false });
  });

  it("derives a local Grype scan view from subcomponent purls", () => {
    const view = grypeScanView(doc);
    expect(view.statements[0]!.products).toEqual([{ "@id": "pkg:npm/lodash@4.17.20" }]);
    expect(view.statements[0]!["@id"]).toBe(doc.statements[0]!["@id"]);
    expect(view["@id"]).toBe(doc["@id"]);
    expect(view).not.toHaveProperty("note");

    const multi = VexDocument.parse({
      ...doc,
      statements: [{
        ...doc.statements[0]!,
        products: [{
          "@id": "pkg:github/guglxni/lucubra-target@a1b2c3d",
          subcomponents: [{ "@id": "pkg:npm/lodash@4.17.20" }, { "@id": "pkg:npm/semver@7.5.1" }],
        }],
      }],
    });
    expect(grypeScanView(multi).statements[0]!.products).toEqual([
      { "@id": "pkg:npm/lodash@4.17.20" },
      { "@id": "pkg:npm/semver@7.5.1" },
    ]);

    const noSubcomponents = VexDocument.parse({
      ...doc,
      statements: [{ ...doc.statements[0]!, products: [{ "@id": "pkg:github/guglxni/lucubra-target@a1b2c3d" }] }],
    });
    expect(grypeScanView(noSubcomponents).statements[0]!.products).toEqual([{ "@id": "pkg:github/guglxni/lucubra-target@a1b2c3d" }]);
  });

  it("lists active and suppressed advisories from Grype JSON", async () => {
    const g = await grypeWithVex("t", file, { exec: fake({ stdout: JSON.stringify({ matches: [{ vulnerability: { id: "GHSA-c" } }], ignoredMatches: [{ vulnerability: { id: "GHSA-a" } }, { vulnerability: { id: "GHSA-a" } }] }) }) });
    expect(g).toMatchObject({ ok: true, matches: ["GHSA-c"], suppressed: ["GHSA-a"] });
  });

  it("passes Grype a local scan view written next to the feed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-grype-"));
    const feed = join(dir, "lucubra.openvex.json");
    writeFileSync(feed, JSON.stringify(doc));
    let args: string[] = [];
    const g = await grypeWithVex("t", feed, {
      exec: async (_cmd, a) => {
        args = a;
        return { code: 0, stdout: JSON.stringify({ matches: [], ignoredMatches: [] }), stderr: "" };
      },
    });
    const view = join(dir, "lucubra.openvex.grype-view.json");
    expect(args[args.indexOf("--vex") + 1]).toBe(view);
    expect(JSON.parse(readFileSync(view, "utf8"))).toEqual(grypeScanView(doc));
    expect(JSON.parse(readFileSync(feed, "utf8"))).toEqual(doc);
    expect(g.ok).toBe(true);
  });
});

describe("budget ledger", () => {
  it("refuses work past the cap and reads Tirion costs", () => {
    const l = new BudgetLedger({ capUsd: 1, entries: [] });
    expect(l.fits(0.6)).toBe(true);
    l.record("a", 0.6, "estimate");
    expect(l.fits(0.6)).toBe(false);
    expect(l.remaining()).toBeCloseTo(0.4);
    expect(() => l.record("b", -1, "x")).toThrow();
    expect(new BudgetLedger(l.state()).spent()).toBeCloseTo(0.6);
    expect(usdFromTirionUsage({ cost_usd: 0.12 })).toBe(0.12);
    expect(usdFromTirionUsage({ tokens: 5 })).toBeNull();
    // Shape from a real Tirion 0.6.0 run on 23 Dec 2026.
    expect(usdFromTirionUsage({ session: { input_tokens: 148866, output_tokens: 6836, estimated_usd_micros: 54661 } })).toBeCloseTo(0.054661, 6);
    expect(usdFromTirionUsage({ session: { estimated_usd_micros: -1 } })).toBeNull();
  });
});
