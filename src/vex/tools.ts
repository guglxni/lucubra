/**
 * External VEX checks (PLAN T-031).
 *
 * vexctl: checked on 22 Dec 2026 with vexctl v0.4.4 built from the Go module
 * proxy. There is no `vexctl validate` command in that release (the docs that
 * said so were wrong), so the check is a round trip: `vexctl merge` loads the
 * file with openvex/go-vex and prints it back; the statements must survive
 * with the same ids, statuses and justifications.
 *
 * Grype: `grype dir:<target> --vex <file> --show-suppressed -o json`. Matching
 * OpenVEX products against a directory scan is open check 9 in
 * docs/VERIFICATION-LOG.md; the report shows whatever Grype says. `--vex` gets
 * the local scan view derived below, not the published feed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { defaultExec, type Exec } from "../util/exec.ts";
import { byCodeUnit } from "../util/order.ts";
import { serializeVex, VexDocument } from "./openvex.ts";

export interface ToolCheck { ran: boolean; ok: boolean; detail: string }

export async function vexctlRoundTrip(file: string, opts: { exec?: Exec; bin?: string } = {}): Promise<ToolCheck> {
  const exec = opts.exec ?? defaultExec;
  const r = await exec(opts.bin ?? "vexctl", ["merge", "--id", "lucubra-check", file], { timeoutMs: 60_000 });
  if (r.spawnError) return { ran: false, ok: false, detail: "vexctl is not installed" };
  if (r.code !== 0) return { ran: true, ok: false, detail: `vexctl could not load the file: ${(r.stderr.split("\n").find((l) => l.includes("Error")) ?? r.stderr).trim().slice(0, 300)}` };
  try {
    const ours = JSON.parse(readFileSync(file, "utf8")) as { statements: { "@id": string; status: string; justification?: string }[] };
    const back = JSON.parse(r.stdout) as { statements?: { "@id": string; status: string; justification?: string }[] };
    const key = (s: { "@id": string; status: string; justification?: string }) => `${s["@id"]}|${s.status}|${s.justification ?? ""}`;
    const a = new Set(ours.statements.map(key));
    const b = new Set((back.statements ?? []).map(key));
    const lost = [...a].filter((k) => !b.has(k));
    return lost.length ? { ran: true, ok: false, detail: `vexctl dropped or changed ${lost.length} statement(s): ${lost.slice(0, 3).join(", ")}` } : { ran: true, ok: true, detail: `vexctl v0.4 loaded all ${a.size} statement(s) unchanged` };
  } catch (e) {
    return { ran: true, ok: false, detail: `could not compare vexctl output: ${(e as Error).message}` };
  }
}

export interface GrypeSummary extends ToolCheck { matches: string[]; suppressed: string[] }

/**
 * Local Grype scan view of a published OpenVEX feed.
 *
 * Grype v0.124 matches a `dir:` scan only when a statement's product `@id` is
 * the package purl itself; it does not look at subcomponents. The published
 * feed keeps the repository product, because "not affected" is only true for
 * this app and must not be read as a claim about the package everywhere.
 * This view moves each subcomponent purl up to be the product so Grype can
 * apply the statement to a local scan. The OpenVEX spec has no top-level note
 * field, so that scope is recorded here instead: this file is a local scan
 * input only, never signed and never published.
 */
export function grypeScanView(doc: VexDocument): VexDocument {
  return {
    ...doc,
    statements: doc.statements.map((s) => ({
      ...s,
      products: s.products.flatMap((p) =>
        p.subcomponents?.length ? p.subcomponents.map((c) => ({ "@id": c["@id"] })) : [{ "@id": p["@id"] }],
      ),
    })),
  };
}

export async function grypeWithVex(targetDir: string, vexFile: string, opts: { exec?: Exec; bin?: string } = {}): Promise<GrypeSummary> {
  const exec = opts.exec ?? defaultExec;
  const viewFile = join(dirname(vexFile), `${basename(vexFile, extname(vexFile))}.grype-view.json`);
  try {
    const feed = VexDocument.parse(JSON.parse(readFileSync(vexFile, "utf8")));
    writeFileSync(viewFile, serializeVex(grypeScanView(feed)));
  } catch (e) {
    return { ran: false, ok: false, detail: `could not derive the Grype scan view: ${(e as Error).message}`, matches: [], suppressed: [] };
  }
  const r = await exec(opts.bin ?? "grype", [`dir:${targetDir}`, "--vex", viewFile, "--show-suppressed", "-o", "json"], { timeoutMs: 10 * 60_000 });
  if (r.spawnError) return { ran: false, ok: false, detail: "grype is not installed", matches: [], suppressed: [] };
  if (r.code !== 0) return { ran: true, ok: false, detail: `grype exited ${r.code}: ${r.stderr.trim().slice(-300)}`, matches: [], suppressed: [] };
  try {
    const doc = JSON.parse(r.stdout) as { matches?: { vulnerability: { id: string } }[]; ignoredMatches?: { vulnerability: { id: string } }[] };
    const matches = [...new Set((doc.matches ?? []).map((m) => m.vulnerability.id))].sort(byCodeUnit);
    const suppressed = [...new Set((doc.ignoredMatches ?? []).map((m) => m.vulnerability.id))].sort(byCodeUnit);
    return { ran: true, ok: true, detail: `grype: ${matches.length} active, ${suppressed.length} suppressed by the VEX feed`, matches, suppressed };
  } catch (e) {
    return { ran: true, ok: false, detail: `grype output unreadable: ${(e as Error).message}`, matches: [], suppressed: [] };
  }
}
