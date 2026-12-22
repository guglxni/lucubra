/**
 * Morning report (PLAN T-041): report/<date>.md and report/<date>.html from the
 * night's summary. Every line comes from parsed data; advisory text is never
 * pasted in.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NightSummary } from "../night.ts";
import { nightLabel } from "../util/label.ts";

const LABEL: Record<string, string> = {
  not_affected: "Not affected",
  affected: "Affected, fix needed",
  under_investigation: "Under investigation",
  fixed: "Fixed",
};

function count(summary: NightSummary, decision: string): number {
  return summary.findings.filter((f) => f.decision === decision).length;
}

export function reportMarkdown(s: NightSummary): string {
  const lines: string[] = [];
  lines.push(`# Lucubra morning report, ${s.date}`, "");
  lines.push(`Commit \`${s.baseSha.slice(0, 7)}\`, generated ${s.generatedAt}.`, "");
  lines.push(`- **Not affected:** ${count(s, "not_affected")}`);
  lines.push(`- **Affected, fix needed:** ${count(s, "affected")}`);
  lines.push(`- **Under investigation:** ${count(s, "under_investigation")}`);
  lines.push(`- **Evidence log:** ${s.verify.ok ? "verifies" : "FAILS verification"}, ${s.treeHead ? `${s.treeHead.size} leaves, root \`${s.treeHead.rootHash.slice(0, 16)}...\`` : "no tree head"}`);
  lines.push(`- **SonarQube taint:** ${s.sonarTaint?.detail ?? "not configured"}`);
  lines.push(`- **Belief index:** ${s.beliefs?.detail ?? "not rebuilt"}`);
  lines.push(`- **VEX feed:** \`${s.vexFile}\`; ${s.vexctl.detail}`);
  lines.push(`- **Grype:** ${s.grype.detail}${s.grype.suppressed.length ? ` (suppressed: ${s.grype.suppressed.join(", ")})` : ""}`);
  lines.push(`- **Spend:** $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}; Tirion: ${s.tirion}`, "");
  lines.push("## Findings", "");
  lines.push("| Rank | Advisory | Package | Decision | Evidence | Leaf |", "| --- | --- | --- | --- | --- | --- |");
  for (const f of [...s.findings].sort((a, b) => a.rank - b.rank)) {
    const ev = f.oracles.map((o) => `${o.oracle}: ${o.verdict}`).join("; ");
    lines.push(`| ${f.rank} | ${f.id}${f.aliases.length ? ` (${f.aliases.join(", ")})` : ""} | ${f.package}@${f.version} | ${LABEL[f.decision] ?? f.decision}${f.justification ? ` (${f.justification})` : ""} | ${ev} | ${f.leaf ?? "-"} |`);
  }
  if (s.fixes?.length) {
    lines.push("", "## Fixes", "");
    for (const x of s.fixes) lines.push(`- **${x.findingId}:** branch \`${x.branch}\`, ${x.passed ? "ladder passed" : `refused at ${x.stoppedAt ?? "setup"}`}${x.pullRequest ? `, pull request #${x.pullRequest}` : ""}. ${x.detail}`);
  }
  lines.push("", "## Why", "");
  for (const f of s.findings) lines.push(`- **${f.id}:** ${f.reason}`);
  if (s.skipped.length) {
    lines.push("", "## Not assessed tonight", "");
    for (const k of s.skipped) lines.push(`- ${k}`);
  }
  if (!s.verify.ok || s.verify.warnings.length) {
    lines.push("", "## Log checks", "");
    for (const x of s.verify.failures) lines.push(`- FAIL: ${x}`);
    for (const x of s.verify.warnings) lines.push(`- warning: ${x}`);
  }
  lines.push("", "Check the log yourself: `node bin/lucubra.ts verify --dir . --key keys/lucubra.pub`", "");
  return lines.join("\n");
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function reportHtml(s: NightSummary): string {
  const rows = [...s.findings]
    .sort((a, b) => a.rank - b.rank)
    .map(
      (f) =>
        `<tr class="${esc(f.decision)}"><td>${f.rank}</td><td>${esc(f.id)}</td><td>${esc(`${f.package}@${f.version}`)}</td><td>${esc(LABEL[f.decision] ?? f.decision)}${f.justification ? `<br><small>${esc(f.justification)}</small>` : ""}</td><td>${f.oracles.map((o) => `${esc(o.oracle)}: ${esc(o.verdict)}`).join("<br>")}</td><td>${f.leaf ?? "-"}</td></tr><tr class="why"><td></td><td colspan="5">${esc(f.reason)}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lucubra morning report ${esc(s.date)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
h1{font-size:1.5rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.4rem;text-align:left;vertical-align:top}
tr.why td{color:#555;font-size:.9em;border-bottom:2px solid #ccc}.not_affected td:nth-child(4){color:#1a7f37}.affected td:nth-child(4){color:#cf222e}.under_investigation td:nth-child(4){color:#9a6700}
.cards{display:flex;gap:1rem;flex-wrap:wrap;margin:1rem 0}.card{border:1px solid #ddd;border-radius:8px;padding:.6rem 1rem}
</style></head><body>
<h1>Lucubra morning report, ${esc(s.date)}</h1>
<p>Commit <code>${esc(s.baseSha.slice(0, 7))}</code>, generated ${esc(s.generatedAt)}.</p>
<div class="cards">
<div class="card"><b>${count(s, "not_affected")}</b> not affected</div>
<div class="card"><b>${count(s, "affected")}</b> affected</div>
<div class="card"><b>${count(s, "under_investigation")}</b> under investigation</div>
<div class="card">log ${s.verify.ok ? "verifies" : "FAILS"}, ${s.treeHead?.size ?? 0} leaves</div>
</div>
<p>SonarQube taint: ${esc(s.sonarTaint?.detail ?? "not configured")}</p>
<p>Belief index: ${esc(s.beliefs?.detail ?? "not rebuilt")}</p>
<p>VEX feed <code>${esc(s.vexFile)}</code>: ${esc(s.vexctl.detail)}. ${esc(s.grype.detail)}.</p>
<table><thead><tr><th>Rank</th><th>Advisory</th><th>Package</th><th>Decision</th><th>Evidence</th><th>Leaf</th></tr></thead><tbody>
${rows}
</tbody></table>
<p><small>Spend $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}. Tirion: ${esc(s.tirion)}.</small></p>
</body></html>
`;
}

export function writeReport(root: string, s: NightSummary): string[] {
  const date = nightLabel(s.date);
  const dir = join(root, "report");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${date}.md`), reportMarkdown(s));
  writeFileSync(join(dir, `${date}.html`), reportHtml(s));
  return [`report/${date}.md`, `report/${date}.html`];
}
