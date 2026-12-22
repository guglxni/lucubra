import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetLedger, usdFromTirionUsage } from "../src/budget.ts";
import { fillTemplate, lastJson, runTirion, tirionReady } from "../src/tirion/headless.ts";
import { grypeWithVex, vexctlRoundTrip } from "../src/vex/tools.ts";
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

describe("vexctl and Grype", () => {
  const doc = { "@context": "https://openvex.dev/ns/v0.2.0", statements: [{ "@id": "lc-stmt:A:a1b2c3d", status: "not_affected", justification: "component_not_present" }] };
  const file = join(mkdtempSync(join(tmpdir(), "lc-vex-")), "v.json");
  writeFileSync(file, JSON.stringify(doc));

  it("passes when vexctl loads every statement unchanged", async () => {
    expect(await vexctlRoundTrip(file, { exec: fake({ stdout: JSON.stringify(doc) }) })).toMatchObject({ ran: true, ok: true });
    const changed = { statements: [{ ...doc.statements[0], status: "affected" }] };
    expect(await vexctlRoundTrip(file, { exec: fake({ stdout: JSON.stringify(changed) }) })).toMatchObject({ ok: false });
    expect(await vexctlRoundTrip(file, { exec: fake({ code: 1, stderr: "Error: merging documents: parsing" }) })).toMatchObject({ ran: true, ok: false });
    expect(await vexctlRoundTrip(file, { exec: fake({ code: null, spawnError: "ENOENT" }) })).toMatchObject({ ran: false });
  });

  it("lists active and suppressed advisories from Grype JSON", async () => {
    const g = await grypeWithVex("t", file, { exec: fake({ stdout: JSON.stringify({ matches: [{ vulnerability: { id: "GHSA-c" } }], ignoredMatches: [{ vulnerability: { id: "GHSA-a" } }, { vulnerability: { id: "GHSA-a" } }] }) }) });
    expect(g).toMatchObject({ ok: true, matches: ["GHSA-c"], suppressed: ["GHSA-a"] });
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
  });
});
