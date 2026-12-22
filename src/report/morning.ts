/**
 * Morning report (PLAN T-041): report/<date>.md, .html and .txt from the
 * night's summary plus the shift facts in runs/<date>.jsonl. Every line comes
 * from parsed data; advisory text is never pasted in.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FindingRow, NightSummary } from "../night.ts";
import { nightLabel } from "../util/label.ts";
import { cleanErrorText, readShift, scrubPaths, type ShiftFacts } from "./shift.ts";

const LABEL: Record<string, string> = {
  not_affected: "Not affected",
  affected: "Affected, fix needed",
  under_investigation: "Under investigation",
  fixed: "Fixed",
};

const JUSTIFICATION_WORDS: Record<string, string> = {
  component_not_present: "the component is not in the shipped app",
  vulnerable_code_not_present: "the vulnerable code is not present",
  vulnerable_code_not_in_execute_path: "the vulnerable code is not in the execute path",
  vulnerable_code_cannot_be_controlled_by_adversary: "an adversary cannot control the vulnerable code",
  inline_mitigations_already_exist: "inline mitigations already exist",
};

const SMALL_NUMBERS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen", "twenty",
];

function count(summary: NightSummary, decision: string): number {
  return summary.findings.filter((f) => f.decision === decision).length;
}

function plural(n: number, one: string, many?: string): string {
  return n === 1 ? one : (many ?? `${one}s`);
}

function numWord(n: number): string {
  return n >= 0 && n < SMALL_NUMBERS.length ? SMALL_NUMBERS[n]! : String(n);
}

function cap(text: string): string {
  return text === "" ? text : text[0]!.toUpperCase() + text.slice(1);
}

function tidy(text: string, max = 160): string {
  return cleanErrorText(text, max);
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function clock(iso: string): string {
  const match = /T(\d{2}:\d{2}:\d{2})/.exec(iso);
  return match ? `${match[1]} UTC` : iso;
}

function capWords(text: string, max = 15): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, max).join(" ");
}

function findingFor(s: NightSummary, id: string): FindingRow | undefined {
  return s.findings.find((f) => f.id === id);
}

function upgradeVersion(detail: string, finding: FindingRow | undefined): string {
  const installed = /installed\s+\S+@([^\s;,]+)/.exec(detail);
  const reason = finding ? /Upgrade\s+\S+\s+to\s+([^\s,.]+)/.exec(finding.reason) : null;
  const version = installed?.[1] ?? reason?.[1];
  const pkg = finding?.package.trim();
  if (version) return pkg ? `${pkg}@${version}` : `fixed version ${version}`;
  if (finding) return pkg ? `${pkg}, fixed version not recorded` : "fixed version not recorded";
  return "fixed version not recorded";
}

function tirionOff(s: NightSummary): boolean {
  return /\boff\b/i.test(s.tirion);
}

function budgetReached(s: NightSummary): boolean {
  return s.budget.spentUsd >= s.budget.capUsd;
}

function headline(s: NightSummary, shift: ShiftFacts | null): string {
  const total = s.findings.length;
  const noise = count(s, "not_affected");
  const affected = count(s, "affected");
  const fixed = count(s, "fixed");
  const investigating = count(s, "under_investigation");
  const affectedIds = new Set(s.findings.filter((f) => f.decision === "affected").map((f) => f.id));
  const passed = s.fixes.filter((x) => x.passed && affectedIds.has(x.findingId)).length;
  const refused = s.fixes.filter((x) => !x.passed && affectedIds.has(x.findingId)).length;
  const lead = `${cap(numWord(total))} ${plural(total, "alert")} came in`;
  let text: string;

  if (total === 0) {
    text = "No alerts came in, and no dependency findings needed a decision";
  } else if (noise === total) {
    text = `${lead}, and ${total === 1 ? "it was" : `all ${numWord(total)} were`} noise`;
  } else {
    const facts: string[] = [];
    if (noise > 0) facts.push(`${numWord(noise)} ${noise === 1 ? "was" : "were"} noise`);
    if (affected > 0) facts.push(`${numWord(affected)} ${affected === 1 ? "is" : "are"} real`);
    if (fixed > 0) facts.push(`${numWord(fixed)} fixed`);
    if (investigating > 0) facts.push(`${numWord(investigating)} ${investigating === 1 ? "is" : "are"} still under investigation`);
    if (facts.length === 0) facts.push("none were cleared");

    let tail = "";
    if (affected > 0) {
      if (passed === affected) {
        tail = affected === 1
          ? ", and it has a tested fix waiting"
          : affected === 2
            ? ", and both have a tested fix waiting"
            : `, and all ${numWord(affected)} have a tested fix waiting`;
      } else {
        const bits: string[] = [];
        if (passed > 0) bits.push(`${numWord(passed)} tested ${plural(passed, "fix", "fixes")} waiting`);
        if (refused > 0) bits.push(`${numWord(refused)} ${plural(refused, "upgrade")} refused`);
        if (bits.length === 0) bits.push("no tested fix yet");
        tail = `, with ${bits.join(" and ")}`;
      }
    }
    text = `${lead}: ${facts.join(", ")}${tail}`;
  }

  if (!s.verify.ok) {
    text += "; the evidence log check failed";
  } else if (shift && (shift.failedSteps.length > 0 || shift.cyclesFailed > 0)) {
    const failedSteps = shift.failedSteps.reduce((sum, step) => sum + step.count, 0);
    text += failedSteps > 0
      ? `; ${numWord(failedSteps)} ${plural(failedSteps, "step")} failed`
      : `; ${numWord(shift.cyclesFailed)} ${plural(shift.cyclesFailed, "cycle")} failed`;
  }

  if (shift?.inProgress) text = `So far, ${text[0]!.toLowerCase()}${text.slice(1)}`;
  return `${text}.`;
}

function needsItems(s: NightSummary): string[] {
  const items: string[] = [];
  const fixes = new Map(s.fixes.map((x) => [x.findingId, x] as const));

  for (const fix of s.fixes) {
    if (!fix.passed) continue;
    const finding = findingFor(s, fix.findingId);
    const version = tidy(upgradeVersion(fix.detail, finding));
    items.push(
      fix.pullRequest
        ? `Review pull request #${fix.pullRequest} for ${fix.findingId} (${version}), then merge it: the ladder passed.`
        : `Merge branch ${fix.branch} for ${fix.findingId} (${version}): the ladder passed.`,
    );
  }

  for (const fix of s.fixes) {
    if (fix.passed) continue;
    const detail = fix.detail.trim();
    const base = detail !== "" ? detail : `refused at ${fix.stoppedAt ?? "setup"}`;
    const why = /^refused/i.test(base) ? base : `refused${fix.stoppedAt ? ` at ${fix.stoppedAt}` : ""}: ${base}`;
    items.push(`Rework ${fix.findingId}: ${sentence(tidy(why, 120))}`);
  }

  for (const finding of s.findings) {
    if (finding.decision === "affected" && !fixes.has(finding.id)) {
      items.push(`Handle ${finding.id} (${finding.package || "unknown package"}@${finding.version || "unknown version"}): affected and no upgrade was attempted.`);
    }
  }

  for (const finding of s.findings) {
    if (finding.decision === "under_investigation") {
      items.push(`Decide ${finding.id} (${finding.package || "unknown package"}@${finding.version || "unknown version"}): still under investigation.`);
    }
  }

  if (!s.verify.ok) {
    const failures = s.verify.failures.length;
    items.push(`Repair the evidence log: verification failed${failures ? ` (${failures} ${plural(failures, "check")})` : ""}.`);
  }

  return items;
}

function wrongItems(s: NightSummary, shift: ShiftFacts | null): string[] {
  const items: string[] = [];

  if (shift && shift.eventCount > 0) {
    for (const step of shift.failedSteps) {
      items.push(`Failed step ${step.step} ${step.count} ${plural(step.count, "time")}: first error: ${sentence(tidy(step.firstError, 100))}`);
    }
    for (const restart of shift.restarts) {
      items.push(`Restart at ${clock(restart.at)}, ${restart.secondsSincePrevious}s after the previous event.`);
    }
    if (shift.pullFailures > 0) {
      const first = shift.pullErrors[0] ? ` First error: ${sentence(tidy(shift.pullErrors[0], 100))}` : "";
      items.push(`Pull failed ${shift.pullFailures} ${plural(shift.pullFailures, "time")}.${first}`);
    }
    if (shift.fixFailures > 0) {
      const first = shift.fixErrors[0] ? ` First error: ${sentence(tidy(shift.fixErrors[0], 100))}` : "";
      items.push(`Fixer could not complete ${shift.fixFailures} ${plural(shift.fixFailures, "upgrade")}.${first}`);
    }
    if (shift.cyclesFailed > 0 && shift.failedSteps.length === 0) {
      items.push(`${cap(numWord(shift.cyclesFailed))} ${plural(shift.cyclesFailed, "cycle")} failed.`);
    }
  }

  for (const fix of s.fixes) {
    if (fix.passed) continue;
    const detail = fix.detail.trim();
    const base = detail !== "" ? detail : `refused at ${fix.stoppedAt ?? "setup"}`;
    const why = /^refused/i.test(base) ? base : `refused${fix.stoppedAt ? ` at ${fix.stoppedAt}` : ""}: ${base}`;
    items.push(`Refused upgrade for ${fix.findingId}: ${sentence(tidy(why, 100))}`);
  }

  if (!s.sonarTaint.ran) {
    const detail = tidy(s.sonarTaint.detail || "no detail recorded", 120);
    if (/not configured/i.test(detail)) {
      const extra = detail.replace(/^.*?not configured[:.\s]*/i, "").trim();
      items.push(`SonarQube taint not configured${extra ? `: ${sentence(extra)}` : "."}`);
    } else {
      items.push(`SonarQube taint did not run: ${sentence(detail)}`);
    }
  }
  if (tirionOff(s)) {
    items.push("Tirion off: no model check ran.");
  } else if (budgetReached(s)) {
    items.push("Tirion budget reached, so some claims had no Tirion check.");
  } else if (/not ready|did not run|not configured/i.test(s.tirion)) {
    items.push(`Tirion did not run: ${sentence(tidy(s.tirion, 120))}`);
  }

  if (!s.verify.ok) {
    const first = s.verify.failures[0] ? ` ${sentence(tidy(s.verify.failures[0], 100))}` : "";
    items.push(`Evidence log verification failed.${first}`);
  } else if (s.verify.warnings.length > 0) {
    items.push(`Evidence log warnings: ${s.verify.warnings.length} ${plural(s.verify.warnings.length, "warning")}; first: ${sentence(tidy(s.verify.warnings[0]!, 100))}`);
  }

  if (items.length > 0) return items;

  if (!shift || shift.eventCount === 0) {
    return ["Nothing broke in the summary; no run log was available to count cycles."];
  }
  const cycles = shift.cyclesSucceeded;
  const soFar = shift.inProgress ? " so far" : "";
  return [
    shift.inProgress
      ? `Nothing broke${soFar}: ${shift.cyclesStarted} ${plural(shift.cyclesStarted, "cycle")} started, ${cycles} completed.`
      : `Nothing broke: ${cycles} ${plural(cycles, "cycle")} completed, no failures recorded.`,
  ];
}

function sleepWhy(finding: FindingRow): string {
  const called = /The app never calls ([^:]+):/.exec(finding.reason);
  if (called?.[1]) return tidy(capWords(`the app never calls ${called[1].trim()}`));
  const mapped = finding.justification ? JUSTIFICATION_WORDS[finding.justification] : undefined;
  if (mapped) return tidy(capWords(mapped));
  const firstClause = finding.reason.split(/[:.]/)[0] ?? "";
  return tidy(capWords(firstClause) || "the evidence supports not affected");
}

function sleepLines(s: NightSummary): string[] {
  return s.findings
    .filter((finding) => finding.decision === "not_affected")
    .sort((a, b) => a.rank - b.rank)
    .map((finding) => {
      const checks = finding.oracles.filter((oracle) => oracle.verdict === "not_reachable").length;
      const pkg = `${finding.package || "unknown package"}${finding.version ? `@${finding.version}` : ""}`;
      return `${pkg}, ${finding.id}: not affected because ${sleepWhy(finding)}; ${checks} independent ${plural(checks, "check")} agreed.`;
    });
}

function crewLines(s: NightSummary, shift: ShiftFacts | null): string[] {
  if (!shift || shift.eventCount === 0) {
    return ["No run log was available, so crew activity is unknown."];
  }
  const present = new Set(shift.steps.map((step) => step.step));
  const assessCount = s.findings.filter((finding) => finding.path === "assess").length;
  const ran = (ids: string[]) => ids.some((id) => present.has(id));
  const statusFor = (ids: string[]): string => {
    const runs = shift.steps.filter((step) => ids.includes(step.step));
    if (runs.some((run) => run.status === "failed")) return "; step failed";
    if (runs.length > 0 && runs.every((run) => run.replayed)) return "; replayed without new work";
    return "";
  };

  const lines: string[] = [];
  if (ran(["scout"])) lines.push(`Scout: read the dependency tree${statusFor(["scout"])}.`);
  if (ran(["triage"])) {
    lines.push(`Triage: ranked the findings, kept ${s.findings.length}, skipped ${s.skipped.length}${statusFor(["triage"])}.`);
  }
  if (ran(["tracer"])) lines.push(`Tracer: traced ${assessCount} ${plural(assessCount, "finding")} with Jelly${statusFor(["tracer"])}.`);
  if (ran(["probe"])) lines.push(`Prober: ran probes for ${assessCount} ${plural(assessCount, "finding")}${statusFor(["probe"])}.`);
  if (ran(["refute"])) lines.push(`Refuter: tried to refute ${assessCount} ${plural(assessCount, "claim")}${statusFor(["refute"])}.`);
  if (ran(["tirion-refute"])) {
    const detail = tirionOff(s) ? "model refuter was off" : s.tirion.trim() || "model refuter ran";
    lines.push(`Tirion: ${sentence(`${detail}${statusFor(["tirion-refute"])}`)}`);
  }
  if (ran(["fix"])) {
    const passed = s.fixes.filter((fix) => fix.passed).length;
    const refused = s.fixes.filter((fix) => !fix.passed).length;
    const affected = count(s, "affected");
    const detail = s.fixes.length > 0
      ? `${passed} ${plural(passed, "upgrade")} passed, ${refused} refused`
      : affected > 0
        ? "no upgrade was attempted"
        : "no upgrade was needed";
    lines.push(`Fixer: ${detail}${statusFor(["fix"])}.`);
  }
  if (ran(["record", "publish"])) {
    lines.push(`Auditor: recorded ${s.findings.length} ${plural(s.findings.length, "finding")}; evidence log ${s.verify.ok ? "verifies" : "FAILS verification"}${statusFor(["record", "publish"])}.`);
  }

  return lines.length > 0 ? lines : ["No crew step was recorded in the run log."];
}

function shiftLines(s: NightSummary, shift: ShiftFacts | null): string[] {
  const hasLog = shift !== null && shift.eventCount > 0;
  const soFar = shift?.inProgress ? " so far" : "";
  const hours = shift && shift.eventCount > 0 ? (shift.durationMs / 3600_000).toFixed(1) : null;
  const cycles = shift && shift.eventCount > 0
    ? `${shift.cyclesStarted} started, ${shift.cyclesSucceeded} succeeded, ${shift.cyclesFailed} failed, ${shift.cyclesReplayed} replayed`
    : "unknown";
  const restarts = shift && shift.eventCount > 0 ? String(shift.restarts.length) : "unknown";
  const first = hasLog
    ? `On duty: ${hours} hours${soFar}; cycles: ${cycles}; restarts: ${restarts}; spend: $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}.`
    : `On duty, cycles and restarts: unknown (no run log); spend: $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}.`;
  const tree = s.treeHead ? `${s.treeHead.size} leaves, root ${s.treeHead.rootHash.slice(0, 16)}...` : "no tree head";
  const second = `Evidence log: ${s.verify.ok ? "verifies" : "FAILS verification"}, ${tree}.`;
  return [first, second, "Verify it yourself: `node bin/lucubra.ts verify --dir . --key keys/lucubra.pub`"];
}

function fullEvidenceMarkdown(s: NightSummary): string[] {
  const lines: string[] = [];
  lines.push("| Rank | Advisory | Package | Decision | Evidence | Leaf |", "| --- | --- | --- | --- | --- | --- |");
  for (const f of [...s.findings].sort((a, b) => a.rank - b.rank)) {
    const ev = f.oracles.map((o) => `${o.oracle}: ${o.verdict}`).join("; ");
    lines.push(`| ${f.rank} | ${f.id}${f.aliases.length ? ` (${f.aliases.join(", ")})` : ""} | ${f.package}@${f.version} | ${LABEL[f.decision] ?? f.decision}${f.justification ? ` (${f.justification})` : ""} | ${ev} | ${f.leaf ?? "-"} |`);
  }
  lines.push("", "### Why", "");
  for (const f of s.findings) lines.push(`- **${f.id}:** ${f.reason}`);
  if (s.fixes.length) {
    lines.push("", "### Fixes", "");
    for (const x of s.fixes) {
      lines.push(`- **${x.findingId}:** branch \`${x.branch}\`, ${x.passed ? "ladder passed" : `refused at ${x.stoppedAt ?? "setup"}`}${x.pullRequest ? `, pull request #${x.pullRequest}` : ""}. ${sentence(tidy(x.detail, 120))}`);
    }
  }
  if (s.skipped.length) {
    lines.push("", "### Not assessed tonight", "");
    for (const k of s.skipped) lines.push(`- ${tidy(k)}`);
  }
  if (!s.verify.ok || s.verify.warnings.length) {
    lines.push("", "### Log checks", "");
    for (const x of s.verify.failures) lines.push(`- FAIL: ${tidy(x)}`);
    for (const x of s.verify.warnings) lines.push(`- warning: ${tidy(x)}`);
  }
  lines.push("", "### Run checks", "");
  lines.push(`- **SonarQube taint:** ${tidy(s.sonarTaint.detail)}`);
  lines.push(`- **Belief index:** ${tidy(s.beliefs.detail)}`);
  lines.push(`- **VEX feed:** \`${s.vexFile}\`; ${tidy(s.vexctl.detail)}`);
  lines.push(`- **Grype:** ${tidy(s.grype.detail)}${s.grype.suppressed.length ? ` (suppressed: ${s.grype.suppressed.map((x) => tidy(x)).join(", ")})` : ""}`);
  lines.push(`- **Spend:** $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}; Tirion: ${tidy(s.tirion)}`);
  return lines;
}

export function reportMarkdown(s: NightSummary, shift: ShiftFacts | null = null): string {
  const lines: string[] = [];
  lines.push(`# Lucubra morning report, ${s.date}`, "");
  lines.push(`Commit \`${s.baseSha.slice(0, 7)}\`, generated ${s.generatedAt}.`, "");
  lines.push("## Headline", "", headline(s, shift), "");
  lines.push("## Needs you", "");
  const needs = needsItems(s);
  if (needs.length === 0) lines.push("Nothing needs you.");
  else for (const item of needs) lines.push(`- [ ] ${item}`);
  lines.push("", "## What went wrong", "");
  for (const item of wrongItems(s, shift)) lines.push(`- ${item}`);
  lines.push("", "## What we let you sleep through", "");
  const sleep = sleepLines(s);
  if (sleep.length === 0) lines.push("No findings were cleared as not affected.");
  else for (const line of sleep) lines.push(`- ${line}`);
  lines.push("", "## Who did what", "");
  for (const line of crewLines(s, shift)) lines.push(`- ${line}`);
  lines.push("", "## The shift", "");
  for (const line of shiftLines(s, shift)) lines.push(line, "");
  lines.push("## Full evidence", "");
  lines.push(...fullEvidenceMarkdown(s));
  lines.push("");
  return scrubPaths(lines.join("\n"));
}

export function reportText(s: NightSummary, shift: ShiftFacts | null, date: string): string {
  const headlineText = headline(s, shift);
  const needs = needsItems(s);
  const wrong = wrongItems(s, shift);
  const link = `Full report: report/${date}.md`;
  const fit = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(0, max - 3)).trimEnd()}...` : text);
  const needsText = needs.length === 0 ? "Nothing needs you." : needs.map((item) => `- ${item}`).join("\n");
  const wrongText = wrong.map((item) => `- ${item}`).join("\n");
  const body = `${headlineText}\n\nNeeds you:\n${fit(needsText, 400)}\n\nWhat went wrong:\n${fit(wrongText, 400)}`;
  const room = 1200 - link.length - 2;
  const fitted = body.length > room ? `${body.slice(0, Math.max(0, room - 3)).trimEnd()}...` : body;
  return scrubPaths(`${fitted}\n\n${link}`);
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function timelineHtml(shift: ShiftFacts | null): string {
  if (!shift || shift.eventCount === 0) {
    return `<p class="muted">No run log was available, so there is no timeline.</p>`;
  }
  const width = 600;
  const middle = 22;
  const xFor = (index: number, total: number) => (total <= 1 ? width / 2 : 20 + (index * (width - 40)) / (total - 1));
  const altParts = shift.cycles.map((cycle) => `cycle ${cycle.cycle} ${cycle.status.replace("_", " ")}`);
  for (const restart of shift.restarts) {
    altParts.push(`restart at ${clock(restart.at)} (${restart.secondsSincePrevious}s after the previous event)`);
  }
  const alt = altParts.length > 0 ? `${altParts.join("; ")}.` : "No cycles started.";

  let marks = "";
  shift.cycles.forEach((cycle, index) => {
    const x = xFor(index, shift.cycles.length).toFixed(1);
    const title = esc(`Cycle ${cycle.cycle}: ${cycle.status.replace("_", " ")}`);
    if (cycle.status === "failed") {
      marks += `<circle cx="${x}" cy="${middle}" r="5" fill="var(--accent)"><title>${title}</title></circle>`;
    } else if (cycle.status === "replayed") {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.5"><title>${title}</title></circle>`;
    } else if (cycle.status === "in_progress") {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="2 2"><title>${title}</title></circle>`;
    } else {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="var(--ink)"><title>${title}</title></circle>`;
    }
  });
  const firstMs = shift.firstStart ? Date.parse(shift.firstStart) : Number.NaN;
  const lastMs = shift.lastEvent ? Date.parse(shift.lastEvent) : Number.NaN;
  for (const restart of shift.restarts) {
    const at = Date.parse(restart.at);
    const ratio = Number.isFinite(at) && Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs > firstMs
      ? (at - firstMs) / (lastMs - firstMs)
      : 0.5;
    const x = (20 + Math.max(0, Math.min(1, ratio)) * (width - 40)).toFixed(1);
    const title = esc(`Restart at ${clock(restart.at)}, ${restart.secondsSincePrevious}s after the previous event`);
    marks += `<path d="M${x} 4V40" stroke="var(--accent)" stroke-width="2"><title>${title}</title></path>`;
  }

  return `<figure class="timeline"><svg viewBox="0 0 ${width} 44" width="100%" height="44" role="img" aria-labelledby="timeline-title timeline-desc"><title id="timeline-title">Night timeline</title><desc id="timeline-desc">${esc(alt)}</desc><line x1="10" y1="${middle}" x2="${width - 10}" y2="${middle}" stroke="var(--ink)" stroke-opacity=".3"/>${marks}</svg><figcaption>${esc(alt)}</figcaption></figure>`;
}

function evidenceHtml(s: NightSummary): string {
  const rows = [...s.findings]
    .sort((a, b) => a.rank - b.rank)
    .map(
      (f) =>
        `<tr class="${esc(f.decision)}"><td>${esc(String(f.rank))}</td><td>${esc(f.id)}${f.aliases.length ? ` (${esc(f.aliases.join(", "))})` : ""}</td><td>${esc(`${f.package}@${f.version}`)}</td><td>${esc(LABEL[f.decision] ?? f.decision)}${f.justification ? `<br><small>${esc(f.justification)}</small>` : ""}</td><td>${f.oracles.map((o) => `${esc(o.oracle)}: ${esc(o.verdict)}`).join("<br>")}</td><td>${esc(String(f.leaf ?? "-"))}</td></tr><tr class="why"><td></td><td colspan="5">${esc(f.reason)}</td></tr>`,
    )
    .join("\n");
  const parts: string[] = [];
  parts.push(`<h2>Findings</h2><div class="table-wrap"><table><thead><tr><th>Rank</th><th>Advisory</th><th>Package</th><th>Decision</th><th>Evidence</th><th>Leaf</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  parts.push(`<h2>Why</h2><ul>${s.findings.map((f) => `<li><strong>${esc(f.id)}:</strong> ${esc(f.reason)}</li>`).join("")}</ul>`);
  if (s.fixes.length) {
    parts.push(`<h2>Fixes</h2><ul>${s.fixes.map((x) => `<li><strong>${esc(x.findingId)}:</strong> branch <code>${esc(x.branch)}</code>, ${x.passed ? "ladder passed" : `refused at ${esc(x.stoppedAt ?? "setup")}`}${x.pullRequest ? `, pull request #${esc(String(x.pullRequest))}` : ""}. ${esc(sentence(tidy(x.detail, 120)))}</li>`).join("")}</ul>`);
  }
  if (s.skipped.length) {
    parts.push(`<h2>Not assessed tonight</h2><ul>${s.skipped.map((k) => `<li>${esc(tidy(k))}</li>`).join("")}</ul>`);
  }
  if (!s.verify.ok || s.verify.warnings.length) {
    const failures = s.verify.failures.map((x) => `<li>FAIL: ${esc(tidy(x))}</li>`).join("");
    const warnings = s.verify.warnings.map((x) => `<li>warning: ${esc(tidy(x))}</li>`).join("");
    parts.push(`<h2>Log checks</h2><ul>${failures}${warnings}</ul>`);
  }
  parts.push(
    `<h2>Run checks</h2><ul>` +
      `<li><strong>SonarQube taint:</strong> ${esc(tidy(s.sonarTaint.detail))}</li>` +
      `<li><strong>Belief index:</strong> ${esc(tidy(s.beliefs.detail))}</li>` +
      `<li><strong>VEX feed:</strong> <code>${esc(s.vexFile)}</code>; ${esc(tidy(s.vexctl.detail))}</li>` +
      `<li><strong>Grype:</strong> ${esc(tidy(s.grype.detail))}${s.grype.suppressed.length ? ` (suppressed: ${s.grype.suppressed.map((x) => esc(tidy(x))).join(", ")})` : ""}</li>` +
      `<li><strong>Spend:</strong> $${esc(s.budget.spentUsd.toFixed(2))} of $${esc(s.budget.capUsd.toFixed(2))}; Tirion: ${esc(tidy(s.tirion))}</li>` +
      `</ul>`,
  );
  return parts.join("\n");
}

export function reportHtml(s: NightSummary, shift: ShiftFacts | null = null): string {
  const needs = needsItems(s);
  const wrong = wrongItems(s, shift);
  const sleep = sleepLines(s);
  const crew = crewLines(s, shift);
  const shiftParts = shiftLines(s, shift);
  const needsHtml = needs.length === 0
    ? "<p>Nothing needs you.</p>"
    : `<ul class="needs">${needs.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
  const wrongHtml = `<ul>${wrong.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
  const sleepHtml = sleep.length === 0
    ? "<p>No findings were cleared as not affected.</p>"
    : `<ul>${sleep.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
  const crewHtml = `<ul>${crew.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
  const shiftHtml = `<p>${esc(shiftParts[0]!)}</p><p>${esc(shiftParts[1]!)}</p><p>Verify it yourself: <code>node bin/lucubra.ts verify --dir . --key keys/lucubra.pub</code></p>`;

  return scrubPaths(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lucubra morning report ${esc(s.date)}</title>
<style>
:root{--paper:#f7f3e8;--ink:#17233b;--muted:#4f5a6d;--accent:#8a4b00;--rule:#d8d0bd}
@media (prefers-color-scheme: dark){:root{--paper:#10141c;--ink:#e8e2d2;--muted:#b8b2a4;--accent:#f0b429;--rule:#39404f}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,-apple-system,sans-serif}
main{max-width:48rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1,h2,h3,summary{font-family:Georgia,"Times New Roman",serif}
h1{font-size:1.7rem;border-bottom:2px solid var(--ink);padding-bottom:.4rem}
h2{font-size:1.2rem;margin:1.6rem 0 .4rem}
h3{font-size:1.05rem;margin:1.2rem 0 .3rem}
p{margin:.4rem 0}
ul{padding-left:1.2rem}
li{margin:.25rem 0}
.needs{list-style:none;padding:0}
.needs li{position:relative;padding-left:1.4rem;margin:.35rem 0}
.needs li::before{content:"";position:absolute;left:0;top:.45em;width:.7em;height:.7em;border:1px solid var(--accent)}
#needs h2{color:var(--accent)}
.muted{color:var(--muted)}
.timeline{margin:1rem 0}
.timeline svg{display:block;width:100%;height:44px}
.timeline figcaption{font-size:.85rem;color:var(--muted)}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.92rem}
th,td{border-bottom:1px solid var(--rule);padding:.35rem;text-align:left;vertical-align:top}
tr.why td{color:var(--muted);font-size:.9em;border-bottom:2px solid var(--rule)}
.affected td:nth-child(4),.under_investigation td:nth-child(4){color:var(--accent);font-weight:600}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
details{border-top:1px solid var(--rule);margin-top:1.5rem;padding-top:.5rem}
summary{cursor:pointer;font-weight:700;font-size:1.2rem}
@media print{:root{--paper:#fff;--ink:#000;--muted:#333;--accent:#7a4000;--rule:#bbb}body{background:#fff;color:#000}main{max-width:none;padding:0}details>*{display:block!important}summary{display:none}.timeline{break-inside:avoid}}
</style></head><body>
<main>
<header><h1>Lucubra morning report, ${esc(s.date)}</h1><p class="muted">Commit <code>${esc(s.baseSha.slice(0, 7))}</code>, generated ${esc(s.generatedAt)}.</p></header>
<section id="headline"><h2>Headline</h2><p>${esc(headline(s, shift))}</p></section>
<section id="needs"><h2>Needs you</h2>${needsHtml}</section>
<section id="wrong"><h2>What went wrong</h2>${wrongHtml}</section>
<section id="sleep"><h2>What we let you sleep through</h2>${sleepHtml}</section>
<section id="crew"><h2>Who did what</h2>${crewHtml}</section>
<section id="shift"><h2>The shift</h2>${timelineHtml(shift)}${shiftHtml}</section>
<details><summary>Full evidence</summary>${evidenceHtml(s)}</details>
</main>
</body></html>
`);
}

export function writeReport(root: string, s: NightSummary): string[] {
  const date = nightLabel(s.date);
  const dir = join(root, "report");
  mkdirSync(dir, { recursive: true });
  const runFile = join(root, "runs", `${date}.jsonl`);
  const shift = existsSync(runFile) ? readShift(readFileSync(runFile, "utf8")) : null;
  writeFileSync(join(dir, `${date}.md`), reportMarkdown(s, shift));
  writeFileSync(join(dir, `${date}.html`), reportHtml(s, shift));
  writeFileSync(join(dir, `${date}.txt`), reportText(s, shift, date));
  return [`report/${date}.md`, `report/${date}.html`, `report/${date}.txt`];
}