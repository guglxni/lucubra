/**
 * Morning report (PLAN T-041): report/<date>.md, .html and .txt from the
 * night's summary plus the shift facts in runs/<date>.jsonl. Every line comes
 * from parsed data; advisory text is never pasted in.
 */
import { byCodeUnit } from "../util/order.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DebateSide, FindingRow, NightSummary } from "../night.ts";
import { nightLabel } from "../util/label.ts";
import { cleanErrorText, readShift, scrubPaths, type ShiftFacts, type ShiftChange } from "./shift.ts";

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

const DECISION_WORDS: Record<string, string> = {
  not_affected: "not affected",
  affected: "affected",
  under_investigation: "under investigation",
  fixed: "fixed",
};

const DISAGREEMENT_ORACLES = [
  ["jelly", "Tracer"],
  ["probe", "Prober"],
  ["refuter", "Refuter"],
  ["tirion_refuter", "Tirion"],
] as const;

const OUTCOME_WORDS: Record<string, string> = {
  upheld: "the claim was upheld",
  refuted: "the claim was refuted",
  contested: "the claim is contested",
  incomplete: "the debate ended incomplete",
};

const MODEL_TEXT_LIMIT = 400;

interface GateAnswer {
  text: string;
  bad: boolean;
}

/** Old summary files have no sonarGate; treat it as unknown, not as an error. */
function mainGate(s: NightSummary): GateAnswer {
  const gate = s.sonarGate;
  if (!gate || typeof gate !== "object") {
    return { text: "main gate unknown; open issue count unknown", bad: true };
  }
  const status = typeof gate.status === "string" && gate.status !== "" ? gate.status : "unknown";
  const issues = gate.openIssues && typeof gate.openIssues === "object"
    ? Object.values(gate.openIssues).reduce((sum, n) => sum + (typeof n === "number" && Number.isFinite(n) ? n : 0), 0)
    : 0;
  const text = `main gate ${status}; ${issues} open ${plural(issues, "issue")}`;
  return { text, bad: !gate.ran || status !== "OK" };
}

/** Old fixes have no author; do not invent one. */
function fixAuthor(fix: NightSummary["fixes"][number]): string {
  const author = (fix as { author?: unknown }).author;
  if (author === "tirion") return "written by Tirion";
  if (author === "npm") return "a plain npm upgrade";
  return "writer unknown";
}

/** A fix has either a gate rung that ran, or no answer because it was not pushed. */
function fixGate(fix: NightSummary["fixes"][number]): GateAnswer & { unjudged?: boolean } {
  const gate = Array.isArray(fix.ladder) ? fix.ladder.find((r) => r.rung === "gate") : undefined;
  if (!gate) return { text: "SonarQube has not judged this branch; it was not pushed", bad: true, unjudged: true };
  return { text: gate.detail, bad: !gate.pass };
}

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

/** Model-written text is untrusted: one line, no home paths, at most 400 characters. */
function modelText(text: unknown): string {
  if (typeof text !== "string") return "";
  const scrubbed = scrubPaths(text).replace(/\s+/g, " ").trim();
  if (scrubbed.length <= MODEL_TEXT_LIMIT) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, MODEL_TEXT_LIMIT - 3)).trimEnd()}...`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function zonedTime(iso: string, timeZone: string | undefined, withZone: boolean): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      ...(timeZone ? { timeZone } : {}),
      ...(withZone ? { timeZoneName: "short" as const } : {}),
    }).formatToParts(new Date(ms));
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    const time = `${value("hour")}:${value("minute")}${value("dayPeriod") ? ` ${value("dayPeriod")}` : ""}`;
    if (!withZone) return time;
    const zone = value("timeZoneName");
    return zone ? `${time} ${zone}` : time;
  } catch {
    return iso;
  }
}

function clock(iso: string, timeZone?: string): string {
  return zonedTime(iso, timeZone, true);
}

function stamp(iso: string, timeZone?: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      ...(timeZone ? { timeZone } : {}),
      timeZoneName: "short",
    }).format(new Date(ms)).replace(/[\u00a0\u202f]/g, " ");
  } catch {
    return iso;
  }
}

function shiftRange(shift: ShiftFacts | null, timeZone?: string): string | null {
  if (!shift?.firstStart || !shift.lastEvent) return null;
  if (!Number.isFinite(Date.parse(shift.firstStart)) || !Number.isFinite(Date.parse(shift.lastEvent))) return null;
  return `${zonedTime(shift.firstStart, timeZone, false)} to ${clock(shift.lastEvent, timeZone)}`;
}

function capWords(text: string, max = 15): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, max).join(" ");
}

function findingFor(s: NightSummary, id: string): FindingRow | undefined {
  return s.findings.find((f) => f.id === id);
}

function decisionWords(decision: string): string {
  return DECISION_WORDS[decision] ?? decision.replace(/_/g, " ");
}

function advisoryLabel(s: NightSummary, id: string): string {
  const finding = findingFor(s, id);
  if (!finding) return id;
  return `${id} (${finding.package || "unknown package"})`;
}

function joinNames(names: string[]): string {
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function changePriority(change: ShiftChange): number {
  return change.from === "not_affected" && change.to === "affected" ? 0 : 1;
}

function changedItem(s: NightSummary, change: ShiftChange, timeZone?: string): string {
  const movement = change.codeMoved ? `, after the code moved to \`${change.baseSha.slice(0, 7)}\`` : "";
  return `${advisoryLabel(s, change.id)}: ${decisionWords(change.from)}, then ${decisionWords(change.to)} from ${clock(change.ts, timeZone)}${movement}.`;
}

/** Answers that changed after an advisory had already been seen, most urgent first. */
export function changedItems(s: NightSummary, shift: ShiftFacts | null = null, timeZone?: string): string[] {
  const changes = shift?.changes ?? [];
  return changes
    .map((change, index) => ({ change, index }))
    .sort((a, b) => changePriority(a.change) - changePriority(b.change) || a.index - b.index)
    .map(({ change }) => changedItem(s, change, timeZone));
}

function isDisagreementOracle(oracle: string): boolean {
  return DISAGREEMENT_ORACLES.some(([id]) => id === oracle);
}

function verdictsFor(finding: FindingRow): Map<string, Set<string>> {
  const verdicts = new Map<string, Set<string>>();
  for (const oracle of finding.oracles) {
    if (!isDisagreementOracle(oracle.oracle)) continue;
    if (oracle.verdict !== "reachable" && oracle.verdict !== "not_reachable") continue;
    const known = verdicts.get(oracle.oracle);
    if (known) known.add(oracle.verdict);
    else verdicts.set(oracle.oracle, new Set<string>([oracle.verdict]));
  }
  return verdicts;
}

function disagreementSides(verdicts: Map<string, Set<string>>): { cannot: string[]; can: string[] } {
  const cannot: string[] = [];
  const can: string[] = [];
  for (const [oracle, name] of DISAGREEMENT_ORACLES) {
    const values = verdicts.get(oracle);
    if (values?.has("not_reachable")) cannot.push(name);
    if (values?.has("reachable")) can.push(name);
  }
  return { cannot, can };
}

type Debate = NonNullable<FindingRow["debate"]>;

function sidePosition(side: DebateSide): string {
  const position = side.first ?? side.last;
  if (position === "holds") return "the claim holds";
  if (position === "broken") return "the claim was broken";
  return "";
}

function sideChanged(side: DebateSide): boolean {
  if (side.withdrawnBecause !== null) return true;
  return side.first !== null && side.last !== null && side.first !== side.last;
}

function agreedFromStart(debate: Debate): boolean {
  const challenger = debate.challenger;
  const defender = debate.defender;
  if (!challenger || !defender) return false;
  if (challenger.first === null || defender.first === null) return false;
  if (challenger.first !== defender.first) return false;
  return !sideChanged(challenger) && !sideChanged(defender);
}

function sideSentence(role: "Challenger" | "Defender", side: DebateSide | null): string {
  const verb = role === "Challenger" ? "said" : "answered";
  if (!side) return role === "Challenger" ? "Challenger recorded no position." : "Defender gave no answer.";
  const position = sidePosition(side);
  const reason = modelText(side.reason);
  if (position === "") {
    const base = `${role} recorded no position`;
    return reason === "" ? `${base}.` : `${base}: ${sentence(reason)}`;
  }
  const claim = role === "Challenger" ? position : `that ${position}`;
  return reason === "" ? `${role} ${verb} ${claim}.` : `${role} ${verb} ${claim}: ${sentence(reason)}`;
}

function changeSentence(debate: Debate): string {
  const changes: string[] = [];
  const describe = (role: string, side: DebateSide | null): void => {
    if (!side) return;
    const why = side.withdrawnBecause === null ? "" : modelText(side.withdrawnBecause);
    if (side.first !== null && side.last !== null && side.first !== side.last) {
      const moved = `${role} changed their mind, from ${side.first} to ${side.last}`;
      changes.push(why === "" ? moved : `${moved} and withdrew: ${sentence(why)}`);
    } else if (side.withdrawnBecause !== null) {
      changes.push(why === "" ? `${role} withdrew` : `${role} withdrew: ${sentence(why)}`);
    }
  };
  describe("Challenger", debate.challenger);
  describe("Defender", debate.defender);
  const bothPresent = debate.challenger !== null && debate.defender !== null;
  const who = changes.length > 0
    ? changes.join("; ")
    : bothPresent
      ? "neither side changed its recorded position"
      : "no change of position was recorded";
  return `${cap(who)}; ${OUTCOME_WORDS[debate.outcome] ?? "the outcome was not recorded"}.`;
}

function debateNarrative(debate: Debate): string {
  if (agreedFromStart(debate)) {
    const reason = modelText(debate.challenger?.reason);
    return `both sides agreed from the start; ${OUTCOME_WORDS[debate.outcome] ?? "the outcome was not recorded"}.${reason === "" ? "" : ` ${cap(sentence(reason))}`}`;
  }
  return [
    sideSentence("Challenger", debate.challenger),
    sideSentence("Defender", debate.defender),
    changeSentence(debate),
  ].join(" ");
}

/** The debate lines for one finding, used by the report and the bot's /why. */
export function debateLines(finding: FindingRow): string[] {
  const debate = finding.debate;
  if (!debate) return [];
  const lines = [`Debate: ${debateNarrative(debate)}`];
  const transcript = modelText(debate.transcript);
  if (transcript !== "") lines.push(`Transcript: ${transcript}`);
  return lines;
}

/** Findings where the crew's reachable and not-reachable verdicts disagree. */
export function disagreementItems(s: NightSummary): string[];
export function disagreementItems(s: NightSummary, shift: ShiftFacts | null | undefined, timeZone?: string): string[];
export function disagreementItems(s: NightSummary): string[] {
  const items: string[] = [];
  const debated = new Set<string>();
  let agreed = 0;
  for (const finding of s.findings) {
    const debate = finding.debate;
    if (!debate) continue;
    debated.add(finding.id);
    // Both agents breaking a claim the other checks had cleared is news, not a count.
    if (agreedFromStart(debate) && debate.outcome === "refuted") {
      const reason = modelText(debate.challenger?.reason);
      items.push(`${advisoryLabel(s, finding.id)}: the other checks cleared it, but the Challenger and the Defender both called the claim broken.${reason === "" ? "" : ` ${cap(sentence(reason))}`}`);
      continue;
    }
    if (agreedFromStart(debate)) {
      agreed++;
      continue;
    }
    items.push(`${advisoryLabel(s, finding.id)}: ${debateNarrative(debate)}`);
  }
  if (agreed > 0) {
    items.unshift(`${cap(numWord(agreed))} ${plural(agreed, "debate")}: both sides agreed from the start.`);
  }
  for (const finding of s.findings) {
    if (debated.has(finding.id)) continue;
    const { cannot, can } = disagreementSides(verdictsFor(finding));
    if (cannot.length === 0 || can.length === 0) continue;
    const outcome = finding.decision === "affected"
      ? "One objection is enough, so it counts as affected."
      : `The final answer is ${decisionWords(finding.decision)}.`;
    items.push(`${advisoryLabel(s, finding.id)}: ${joinNames(cannot)} said the code cannot be reached. ${joinNames(can)} said it can. ${outcome}`);
  }
  return items;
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

const TIRION_ORACLE = "tirion_refuter";

/** Tirion's ready detail is the provider rows from `tirion doctor`, e.g. provider:bedrock-2. */
function tirionNamesReadyProvider(s: NightSummary): boolean {
  const text = s.tirion.trim();
  if (text === "") return false;
  return text.split(",").every((part) => /^provider:\S+/.test(part.trim()));
}

function checksAgreed(finding: FindingRow): number {
  return finding.oracles.filter((oracle) => oracle.verdict === "not_reachable").length;
}

function missedTirionChecks(s: NightSummary): FindingRow[] {
  if (!tirionNamesReadyProvider(s)) return [];
  return s.findings.filter((finding) =>
    finding.path === "assess"
    && finding.decision === "not_affected"
    && finding.justification !== "component_not_present"
    && !finding.oracles.some((oracle) => oracle.oracle === TIRION_ORACLE));
}

function tirionWork(s: NightSummary): { tried: number; broke: number } {
  let tried = 0;
  let broke = 0;
  for (const finding of s.findings) {
    for (const oracle of finding.oracles) {
      if (oracle.oracle !== TIRION_ORACLE) continue;
      tried++;
      if (oracle.verdict === "reachable") broke++;
    }
  }
  return { tried, broke };
}

function tirionWorkSentence(s: NightSummary): string {
  const { tried, broke } = tirionWork(s);
  return `tried to break ${tried} not affected ${plural(tried, "claim")} and broke ${broke}`;
}

function tirionRunDetail(s: NightSummary): string {
  if (tirionOff(s)) return "off; no model check ran";
  if (tirionNamesReadyProvider(s)) return tirionWorkSentence(s);
  return s.tirion.trim() || "no detail recorded";
}

function probeCallCount(s: NightSummary): number | null {
  for (const finding of s.findings) {
    for (const oracle of finding.oracles) {
      if (oracle.oracle !== "probe") continue;
      const match = /not reached in (\d+) generated calls/.exec(oracle.detail);
      if (match?.[1]) return Number(match[1]);
    }
  }
  return null;
}

function targetVersion(detail: string, finding: FindingRow | undefined): string | null {
  const installed = /installed\s+\S+@([^\s;,]+)/.exec(detail);
  const reason = finding ? /Upgrade\s+\S+\s+to\s+([^\s,.]+)/.exec(finding.reason) : null;
  return installed?.[1] ?? reason?.[1] ?? null;
}

function compareVersions(a: string, b: string): number {
  const part = (text: string): (number | string)[] => text.split(/[.+-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const left = part(a);
  const right = part(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x - y;
    } else {
      const cmp = String(x).localeCompare(String(y));
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function headline(s: NightSummary, shift: ShiftFacts | null): string {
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

interface PassedUpgrade {
  fix: NightSummary["fixes"][number];
  finding: FindingRow | undefined;
  version: string;
  note: string;
}

/** Passed upgrades from one installed version together, highest target first. */
function orderedPassedUpgrades(s: NightSummary): PassedUpgrade[] {
  const groups = new Map<string, PassedUpgrade[]>();
  for (const fix of s.fixes) {
    if (!fix.passed) continue;
    const finding = findingFor(s, fix.findingId);
    const pkg = finding?.package.trim() ?? "";
    const installed = finding?.version.trim() ?? "";
    const key = pkg !== "" && installed !== "" ? `${pkg}\u0000${installed}` : `fix\u0000${fix.findingId}`;
    const entry: PassedUpgrade = { fix, finding, version: tidy(upgradeVersion(fix.detail, finding)), note: "" };
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const ordered: PassedUpgrade[] = [];
  for (const group of groups.values()) {
    if (group.length > 1) {
      const versionOf = (entry: PassedUpgrade) => targetVersion(entry.fix.detail, entry.finding);
      group.sort((a, b) => {
        const av = versionOf(a);
        const bv = versionOf(b);
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        return compareVersions(bv, av);
      });
      if (group.filter((entry) => versionOf(entry) !== null).length >= 2) {
        group[0]!.note = group.length === 2
          ? " It is the higher of two upgrades of the same package, so start with this one."
          : ` It is the highest of ${numWord(group.length)} upgrades of the same package, so start with this one.`;
      }
    }
    ordered.push(...group);
  }
  return ordered;
}

/** Above this many undecided alerts, the report counts them by package. */
const MAX_UNDECIDED_ITEMS = 5;

function contestedItems(s: NightSummary): string[] {
  const items: string[] = [];
  for (const finding of s.findings) {
    const debate = finding.debate;
    if (!debate || debate.outcome !== "contested") continue;
    const transcript = modelText(debate.transcript);
    const transcriptText = transcript === "" ? "Transcript: not recorded." : `Transcript: \`${transcript}\`.`;
    items.push(
      `Settle ${finding.id} (${finding.package || "unknown package"}): the claim is contested. ${sideSentence("Challenger", debate.challenger)} ${sideSentence("Defender", debate.defender)} ${transcriptText}`,
    );
  }
  return items;
}

/** One item per waiting merge, with what is known about its pull request. */
function mergeRequestItems(s: NightSummary): string[] {
  const upgrades = orderedPassedUpgrades(s);
  return (s.mergeRequests ?? []).map((request) => {
    const commit = request.headSha.slice(0, 7);
    const upgrade = upgrades.find(({ fix }) => fix.pullRequest === request.pullRequest);
    const author = upgrade ? `, ${fixAuthor(upgrade.fix)}` : "";
    const more = upgrade ? ` ${cap(sentence(tidy(fixGate(upgrade.fix).text, 100)))}${upgrade.note}` : "";
    return `Approve merge request ${request.id} for ${request.findingId} (${request.package}@${request.version}${author}): pull request #${request.pullRequest}, commit \`${commit}\`. Run \`node bin/lucubra.ts approvals approve ${request.id}\`.${more}`;
  });
}

/** Findings fixed during the night, with the version change and the reason. */
export function fixedItems(s: NightSummary): string[] {
  return (s.fixed ?? []).map((fix) => {
    const to = fix.to !== null && fix.to.trim() !== "" ? fix.to : null;
    const change = to === null ? `${fix.from} (fixed version not recorded)` : `${fix.from} -> ${to}`;
    const reason = modelText(fix.reason);
    return `${fix.id} (${fix.package}): ${change}${reason === "" ? "." : `. ${sentence(reason)}`}`;
  });
}

export function hasDebates(s: NightSummary): boolean {
  return s.findings.some((finding) => finding.debate !== undefined && finding.debate !== null);
}

/** New lessons, or null when the summary has no lessons field. */
export function learnedItems(s: NightSummary): string[] | null {
  if (!s.lessons) return null;
  return s.lessons.learned.map((lesson) => modelText(lesson)).filter((lesson) => lesson !== "");
}

export function lessonsStatus(s: NightSummary): string[] {
  const lessons = s.lessons;
  if (!lessons) return [];
  const live = Number.isFinite(lessons.live) ? lessons.live : 0;
  const line = live === 0
    ? "No older lessons are still live."
    : live === 1
      ? "One older lesson is still live."
      : `${cap(numWord(live))} older ${plural(live, "lesson")} are still live.`;
  const lines = [line];
  if (lessons.note !== null && lessons.note.trim() !== "") {
    lines.push(`Note: ${sentence(modelText(lessons.note))}`);
  }
  return lines;
}

export function needsItems(s: NightSummary): string[] {
  const items: string[] = [];
  const fixes = new Map(s.fixes.map((x) => [x.findingId, x] as const));

  // Human decisions that cannot be inferred from the ladder come first.
  items.push(...contestedItems(s), ...mergeRequestItems(s));

  const queued = new Set((s.mergeRequests ?? []).map((request) => request.pullRequest));
  for (const { fix, version, note } of orderedPassedUpgrades(s)) {
    if (fix.pullRequest && queued.has(fix.pullRequest)) continue;
    const about = `${version}, ${fixAuthor(fix)}`;
    const gate = fixGate(fix);
    const look = ` Read it: \`git diff main...${fix.branch}\`.`;
    items.push(
      fix.pullRequest
        ? `Review pull request #${fix.pullRequest} for ${fix.findingId} (${about}), then merge it. ${cap(sentence(tidy(gate.text, 100)))}${note}`
        : `Merge branch ${fix.branch} for ${fix.findingId} (${about}). It passed our checks.${look}${note}`,
    );
  }

  for (const fix of s.fixes) {
    if (fix.passed) continue;
    const detail = fix.detail.trim();
    const base = detail !== "" ? detail : `refused at ${fix.stoppedAt ?? "setup"}`;
    const why = /^refused/i.test(base) ? base : `refused${fix.stoppedAt ? ` at ${fix.stoppedAt}` : ""}: ${base}`;
    items.push(`Rework ${fix.findingId}: ${sentence(tidy(why, 120))} It was ${fixAuthor(fix) === "writer unknown" ? "written by an unrecorded author" : fixAuthor(fix)}.`);
  }

  for (const finding of s.findings) {
    if (finding.decision === "affected" && !fixes.has(finding.id)) {
      items.push(`Handle ${finding.id} (${finding.package || "unknown package"}@${finding.version || "unknown version"}): affected and no upgrade was attempted.`);
    }
  }

  // A contested claim is already listed above, with both arguments.
  const undecided = s.findings.filter((finding) => finding.decision === "under_investigation" && finding.debate?.outcome !== "contested");
  if (undecided.length > MAX_UNDECIDED_ITEMS) {
    // A long list of the same sentence hides the items above it, so count them by package.
    const packages = new Map<string, number>();
    for (const finding of undecided) packages.set(finding.package || "unknown package", (packages.get(finding.package || "unknown package") ?? 0) + 1);
    const counts = [...packages].sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0])).map(([name, count]) => `${name} (${count})`);
    items.push(`Decide ${undecided.length} alerts that are still under investigation: ${counts.join(", ")}. Each one is in the evidence table.`);
  } else {
    for (const finding of undecided) {
      items.push(`Decide ${finding.id} (${finding.package || "unknown package"}@${finding.version || "unknown version"}): still under investigation.`);
    }
  }

  if (!s.verify.ok) {
    const failures = s.verify.failures.length;
    items.push(`Repair the evidence log: verification failed${failures ? ` (${failures} ${plural(failures, "check")})` : ""}.`);
  }

  return items;
}

export function wrongItems(s: NightSummary, shift: ShiftFacts | null, timeZone?: string): string[] {
  const items: string[] = [];

  if (shift && shift.eventCount > 0) {
    for (const step of shift.failedSteps) {
      items.push(`Failed step ${step.step} ${step.count} ${plural(step.count, "time")}: first error: ${sentence(tidy(step.firstError, 140))}`);
    }
    for (const restart of shift.restarts) {
      items.push(`Restart at ${clock(restart.at, timeZone)}, ${restart.secondsSincePrevious}s after the previous event.`);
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

  for (const fix of s.fixes) {
    if (fix.author !== "npm" || !fix.tirionRuns) continue;
    const why = /tirion could not write the fix: ([^;]+)/.exec(fix.detail)?.[1];
    items.push(`Tirion could not write the fix for ${fix.findingId}${why ? ` (${tidy(why, 80)})` : ""}, so it is a plain npm upgrade with no new test.`);
  }

  for (const fix of s.fixes) {
    if (fix.author === "tirion" && fix.detail.includes("does not prove the fix")) {
      items.push(`Tirion's new test for ${fix.findingId} also passes on the old version, so it does not prove the fix.`);
    }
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
  } else if (tirionNamesReadyProvider(s)) {
    for (const finding of missedTirionChecks(s)) {
      const n = checksAgreed(finding);
      items.push(`Tirion's budget ran out before ${finding.id}; its answer rests on ${n} checks instead of ${n + 1}.`);
    }
  } else if (/not ready|did not run|not configured/i.test(s.tirion)) {
    items.push(`Tirion did not run: ${sentence(tidy(s.tirion, 120))}`);
  }

  if (!s.verify.ok) {
    const first = s.verify.failures[0] ? ` ${sentence(tidy(s.verify.failures[0], 100))}` : "";
    items.push(`Evidence log verification failed.${first}`);
  } else if (s.verify.warnings.length > 0) {
    items.push(`Evidence log warnings: ${s.verify.warnings.length} ${plural(s.verify.warnings.length, "warning")}; first: ${sentence(tidy(s.verify.warnings[0]!, 100))}`);
  }

  const main = mainGate(s);
  if (main.bad) {
    const detail = s.sonarGate?.detail ? ` ${sentence(tidy(s.sonarGate.detail, 100))}` : "";
    items.push(`SonarQube ${main.text}.${detail}`);
  }
  const unjudged: string[] = [];
  for (const fix of s.fixes) {
    const gate = fixGate(fix);
    if (gate.unjudged) { if (fix.passed) unjudged.push(fix.findingId); }
    else if (gate.bad) items.push(`SonarQube gate for ${fix.findingId}: ${sentence(tidy(gate.text, 120))}`);
  }
  if (unjudged.length > 0) items.push(`SonarQube has not judged the ${plural(unjudged.length, "fix", "fixes")} for ${unjudged.join(" and ")}: never pushed.`);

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

function calledFunctions(finding: FindingRow): string[] | null {
  const called = /The app never calls ([^:]+):/.exec(finding.reason);
  if (!called?.[1]) return null;
  const prefix = `${finding.package}.`;
  const names = called[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => (finding.package && name.startsWith(prefix) ? name.slice(prefix.length) : name));
  return names.length > 0 ? names : null;
}

export function sleepLines(s: NightSummary): string[] {
  const groups = new Map<string, { pkg: string; version: string; findings: FindingRow[] }>();
  const cleared = s.findings
    .filter((finding) => finding.decision === "not_affected")
    .sort((a, b) => a.rank - b.rank);
  for (const finding of cleared) {
    const pkg = finding.package.trim() || "unknown package";
    const version = finding.version.trim();
    const key = `${pkg}\u0000${version}`;
    const group = groups.get(key);
    if (group) group.findings.push(finding);
    else groups.set(key, { pkg, version, findings: [finding] });
  }

  return [...groups.values()].map((group) => {
    const ids = group.findings.map((finding) => finding.id);
    const checks = group.findings.map(checksAgreed);
    const low = Math.min(...checks);
    const high = Math.max(...checks);
    const checkText = low === high
      ? `${low} independent ${plural(low, "check")} agreed`
      : `${low} to ${high} independent checks agreed`;

    const names: string[] = [];
    let allCalled = true;
    for (const finding of group.findings) {
      const called = calledFunctions(finding);
      if (!called) {
        allCalled = false;
        break;
      }
      names.push(...called);
    }
    let why: string;
    if (allCalled) {
      const unique = [...new Set(names)];
      const shown = unique.slice(0, 3).join(", ");
      why = `The app never calls ${shown}${unique.length > 3 ? ", ..." : ""}`;
    } else {
      why = cap([...new Set(group.findings.map(sleepWhy))].join("; "));
    }

    const label = `${group.pkg} ${group.version || "unknown version"}`;
    return `${label}: ${group.findings.length} ${plural(group.findings.length, "alert")}. ${sentence(why)} ${sentence(checkText)} Advisories: ${ids.join(", ")}.`;
  });
}

function needsVoice(s: NightSummary, itemCount: number, trouble: boolean): string | null {
  if (itemCount === 0) return trouble ? null : "The desk is clear. Finish your coffee.";
  if (trouble || itemCount !== s.fixes.length || s.fixes.some((fix) => !fix.passed)) return null;
  return itemCount === 1 ? "One fix is ready. Coffee first, then read the diff." : `${cap(numWord(itemCount))} fixes are ready. Coffee first, then read the diffs.`;
}

function wrongVoice(items: string[]): string | null {
  if (items.some((item) => !item.startsWith("Nothing broke"))) return null;
  if (items.length === 1 && items[0]!.startsWith("Nothing broke in the summary")) return "No log, no cycle count.";
  return "A dull night, which is the goal.";
}

function nightHadTrouble(s: NightSummary, shift: ShiftFacts | null): boolean {
  return !s.verify.ok
    || (shift?.failedSteps.length ?? 0) > 0
    || (shift?.cyclesFailed ?? 0) > 0
    || (shift?.pullFailures ?? 0) > 0
    || (shift?.fixFailures ?? 0) > 0
    || s.fixes.some((fix) => !fix.passed)
    || missedTirionChecks(s).length > 0
    || mainGate(s).bad
    || s.fixes.some((fix) => fixGate(fix).bad);
}

function sleepVoice(s: NightSummary, trouble: boolean): string {
  const noise = count(s, "not_affected");
  if (noise === 0) return "No noise to sleep through.";
  if (trouble) return noise === 1 ? "One alarm, checked and cleared." : `${cap(numWord(noise))} alarms, checked and cleared.`;
  if (noise === 1) return "One alarm, no fire.";
  return `${cap(numWord(noise))} alarms, no fire.`;
}

function crewVoice(s: NightSummary, shift: ShiftFacts | null): string | null {
  if (!shift || shift.eventCount === 0) return "No log, no crew report.";
  return nightHadTrouble(s, shift) ? null : "Everyone turned up. Nobody touched the thermostat, because nobody has hands.";
}

function shiftVoice(s: NightSummary, shift: ShiftFacts | null): string | null {
  if (!shift || shift.eventCount === 0) return "No log, no timeline.";
  if (nightHadTrouble(s, shift) || shift.cyclesReplayed === 0) return null;
  return `We checked again ${numWord(shift.cyclesReplayed)} ${plural(shift.cyclesReplayed, "time")}. Same code, same answers, no second bill.`;
}

/** "2 written by Tirion" for the Fixer's line; empty when nobody wrote anything. */
function authorship(s: NightSummary): string {
  const by = (author: string) => s.fixes.filter((fix) => fixAuthor(fix) === author).length;
  const parts: string[] = [];
  for (const author of ["written by Tirion", "a plain npm upgrade", "writer unknown"]) {
    const n = by(author);
    if (n > 0) parts.push(`${n} ${n > 1 && author === "a plain npm upgrade" ? "plain npm upgrades" : author}`);
  }
  return parts.join(", ");
}

function crewGateLine(s: NightSummary): string {
  return `SonarQube: ${sentence(mainGate(s).text)}`;
}

function crewLines(s: NightSummary, shift: ShiftFacts | null): string[] {
  if (!shift || shift.eventCount === 0) {
    return ["No run log was available, so crew activity is unknown.", crewGateLine(s)];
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
  if (ran(["probe"])) {
    const calls = probeCallCount(s);
    const probeOracles = s.findings.flatMap((finding) => finding.oracles.filter((oracle) => oracle.oracle === "probe"));
    const outcome = probeOracles.some((oracle) => oracle.verdict === "reachable")
      ? "Somebody answered"
      : probeOracles.some((oracle) => oracle.verdict === "not_reachable")
        ? "Nobody answered"
        : "No clear answer";
    lines.push(`Prober: knocked on every route${calls === null ? "" : ` ${calls} times`}. ${outcome}${statusFor(["probe"])}.`);
  }
  if (ran(["refute"])) lines.push(`Refuter: tried to refute ${assessCount} ${plural(assessCount, "claim")}${statusFor(["refute"])}.`);
  if (ran(["tirion-refute"])) {
    const detail = tirionRunDetail(s);
    lines.push(`Tirion: ${sentence(`${detail}${statusFor(["tirion-refute"])}`)}`);
  }
  if (ran(["fix"])) {
    const passed = s.fixes.filter((fix) => fix.passed).length;
    const refused = s.fixes.filter((fix) => !fix.passed).length;
    const affected = count(s, "affected");
    const detail = s.fixes.length > 0
      ? `${passed} ${plural(passed, "upgrade")} passed, ${refused} refused; ${authorship(s)}`
      : affected > 0
        ? "no upgrade was attempted"
        : "no upgrade was needed";
    lines.push(`Fixer: ${detail}${statusFor(["fix"])}.`);
  }
  if (ran(["record", "publish"])) {
    lines.push(`Auditor: recorded ${s.findings.length} ${plural(s.findings.length, "finding")}; evidence log ${s.verify.ok ? "verifies" : "FAILS verification"}${statusFor(["record", "publish"])}.`);
  }

  lines.push(crewGateLine(s));
  return lines.length > 0 ? lines : ["No crew step was recorded in the run log."];
}

/** Escapes a line, then turns its `code` spans into code elements. An unpaired backtick stays as it is. */
function escWithCode(line: string): string {
  const parts = esc(line).split("`");
  if (parts.length % 2 === 0) return esc(line);
  return parts.map((part, i) => (i % 2 === 1 ? `<code>${part}</code>` : part)).join("");
}

function shiftLines(s: NightSummary, shift: ShiftFacts | null, timeZone?: string): string[] {
  const hasLog = shift !== null && shift.eventCount > 0;
  const soFar = shift?.inProgress ? " so far" : "";
  const hours = shift && shift.eventCount > 0 ? (shift.durationMs / 3600_000).toFixed(1) : null;
  const running = shift?.cycles.filter((c) => c.status === "in_progress").length ?? 0;
  const cycles = shift && shift.eventCount > 0
    ? `${shift.cyclesStarted} started, ${shift.cyclesSucceeded} succeeded, ${shift.cyclesFailed} failed, ${shift.cyclesReplayed} replayed${running > 0 ? `, ${running} still running when this was written` : ""}`
    : "unknown";
  const restarts = shift && shift.eventCount > 0 ? String(shift.restarts.length) : "unknown";
  const first = hasLog
    ? `On duty: ${hours} hours${soFar}; cycles: ${cycles}; restarts: ${restarts}; estimated spend: $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}.`
    : `On duty, cycles and restarts: unknown (no run log); estimated spend: $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}.`;
  const range = shiftRange(shift, timeZone);
  const tree = s.treeHead ? `${s.treeHead.size} leaves, root ${s.treeHead.rootHash.slice(0, 16)}...` : "no tree head";
  const second = `Evidence log: ${s.verify.ok ? "verifies" : "FAILS verification"}, ${tree}.`;
  return [
    first,
    ...(range ? [`Shift: ${range}.`] : []),
    second,
    "Verify it yourself: `node bin/lucubra.ts verify --dir . --key keys/lucubra.pub`",
  ];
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
      lines.push(`- **${x.findingId}:** branch \`${x.branch}\`, ${x.passed ? "ladder passed" : `refused at ${x.stoppedAt ?? "setup"}`}${x.pullRequest ? `, pull request #${x.pullRequest}` : ""}; ${fixAuthor(x)}; gate: ${sentence(tidy(fixGate(x).text, 120))} ${sentence(tidy(x.detail, 120))}`);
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
  lines.push(`- **SonarQube gate:** ${tidy(mainGate(s).text)}${s.sonarGate?.detail ? `; ${tidy(s.sonarGate.detail)}` : ""}`);
  lines.push(`- **Belief index:** ${tidy(s.beliefs.detail)}`);
  lines.push(`- **VEX feed:** \`${s.vexFile}\`; ${tidy(s.vexctl.detail)}`);
  lines.push(`- **Grype:** ${tidy(s.grype.detail)}${s.grype.suppressed.length ? ` (suppressed: ${s.grype.suppressed.map((x) => tidy(x)).join(", ")})` : ""}`);
  lines.push(`- **Estimated spend:** $${s.budget.spentUsd.toFixed(2)} of $${s.budget.capUsd.toFixed(2)}; Tirion: ${tidy(tirionRunDetail(s))}`);
  return lines;
}

export function reportMarkdown(s: NightSummary, shift: ShiftFacts | null = null, timeZone?: string): string {
  const lines: string[] = [];
  const trouble = nightHadTrouble(s, shift);
  lines.push(`# Lucubra morning report, ${s.date}`, "");
  lines.push(`Commit \`${s.baseSha.slice(0, 7)}\`, generated ${stamp(s.generatedAt, timeZone)}.`, "");
  lines.push("## Headline", "", headline(s, shift), "");
  lines.push("## Needs you", "");
  const needs = needsItems(s);
  const needsLine = needsVoice(s, needs.length, trouble);
  if (needsLine) lines.push(needsLine, "");
  if (needs.length === 0) lines.push("Nothing needs you.");
  else for (const item of needs) lines.push(`- [ ] ${item}`);
  const changed = changedItems(s, shift, timeZone);
  if (changed.length > 0) {
    lines.push("", "## Answers that changed", "");
    for (const item of changed) lines.push(`- ${item}`);
  }
  lines.push("", "## What went wrong", "");
  const wrong = wrongItems(s, shift, timeZone);
  const wrongLine = wrongVoice(wrong);
  if (wrongLine) lines.push(wrongLine, "");
  for (const item of wrong) lines.push(`- ${item}`);
  const disagreements = disagreementItems(s);
  if (disagreements.length > 0) {
    lines.push("", "## Where the crew disagreed", "");
    for (const item of disagreements) lines.push(`- ${item}`);
  }
  const fixed = fixedItems(s);
  if (fixed.length > 0) {
    lines.push("", "## Fixed since the last answer", "");
    for (const item of fixed) lines.push(`- ${item}`);
  }
  const learned = learnedItems(s);
  if (learned !== null) {
    lines.push("", "## Learned tonight", "");
    for (const item of learned) lines.push(`- ${item}`);
    for (const line of lessonsStatus(s)) lines.push(line);
  }
  lines.push("", "## What we let you sleep through", "");
  const sleep = sleepLines(s);
  const sleepLine = sleepVoice(s, trouble);
  if (sleepLine) lines.push(sleepLine, "");
  if (sleep.length === 0) lines.push("No findings were cleared as not affected.");
  else for (const line of sleep) lines.push(`- ${line}`);
  lines.push("", "## Who did what", "");
  const crewLine = crewVoice(s, shift);
  if (crewLine) lines.push(crewLine, "");
  for (const line of crewLines(s, shift)) lines.push(`- ${line}`);
  lines.push("", "## The shift", "");
  const shiftLine = shiftVoice(s, shift);
  if (shiftLine) lines.push(shiftLine, "");
  for (const line of shiftLines(s, shift, timeZone)) lines.push(line, "");
  lines.push("## Full evidence", "");
  lines.push(...fullEvidenceMarkdown(s));
  lines.push("");
  return scrubPaths(lines.join("\n"));
}

export function reportText(s: NightSummary, shift: ShiftFacts | null, date: string, timeZone?: string): string {
  const headlineText = headline(s, shift);
  const needs = needsItems(s);
  const wrong = wrongItems(s, shift, timeZone);
  const link = `Full report: report/${date}.md`;
  const fit = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(0, max - 3)).trimEnd()}...` : text);
  const needsRoom = (s.mergeRequests?.length ?? 0) > 0 || s.findings.some((finding) => finding.debate?.outcome === "contested") ? 600 : 400;
  const needsText = needs.length === 0 ? "Nothing needs you." : fit(needs.map((item) => `- ${item}`).join("\n"), needsRoom);
  const wrongText = wrong.map((item) => `- ${item}`).join("\n");
  const sections = [
    `Needs you:\n${needsText}`,
    `What went wrong:\n${fit(wrongText, 400)}`,
  ];
  if (hasDebates(s)) {
    const disagreements = disagreementItems(s);
    if (disagreements.length > 0) {
      sections.push(`Where the crew disagreed:\n${fit(disagreements.map((item) => `- ${item}`).join("\n"), 400)}`);
    }
  }
  const fixed = fixedItems(s);
  if (fixed.length > 0) {
    sections.push(`Fixed since the last answer:\n${fit(fixed.map((item) => `- ${item}`).join("\n"), 400)}`);
  }
  const learned = learnedItems(s);
  if (learned !== null) {
    const lessonLines = [...learned.map((item) => `- ${item}`), ...lessonsStatus(s)];
    sections.push(`Learned tonight:\n${fit(lessonLines.join("\n"), 400)}`);
  }
  const body = `${headlineText}\n\n${sections.join("\n\n")}`;
  const room = 1200 - link.length - 2;
  const fitted = body.length > room ? `${body.slice(0, Math.max(0, room - 3)).trimEnd()}...` : body;
  return scrubPaths(`${fitted}\n\n${link}`);
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function timelineHtml(shift: ShiftFacts | null, timeZone?: string): string {
  if (!shift || shift.eventCount === 0) {
    return `<p class="muted">No run log was available, so there is no timeline.</p>`;
  }
  const width = 600;
  const middle = 22;
  const firstMs = shift.firstStart ? Date.parse(shift.firstStart) : Number.NaN;
  const lastMs = shift.lastEvent ? Date.parse(shift.lastEvent) : Number.NaN;
  const xForTime = (iso: string | null, index: number, total: number): number => {
    const at = iso ? Date.parse(iso) : Number.NaN;
    if (Number.isFinite(at) && Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs > firstMs) {
      const ratio = Math.max(0, Math.min(1, (at - firstMs) / (lastMs - firstMs)));
      return 20 + ratio * (width - 40);
    }
    return total <= 1 ? width / 2 : 20 + (index * (width - 40)) / (total - 1);
  };

  const altParts = shift.cycles.map((cycle) => `cycle ${cycle.cycle} ${cycle.status.replace("_", " ")}`);
  for (const restart of shift.restarts) {
    altParts.push(`restart at ${clock(restart.at, timeZone)} (${restart.secondsSincePrevious}s after the previous event)`);
  }
  const alt = altParts.length > 0 ? `${altParts.join("; ")}.` : "No cycles started.";

  const cycleLayouts = shift.cycles
    .map((cycle, index) => {
      const started = cycle.startedAt && Number.isFinite(Date.parse(cycle.startedAt)) ? cycle.startedAt : cycle.endedAt;
      const at = started ? Date.parse(started) : Number.NaN;
      return { cycle, started, at: Number.isFinite(at) ? at : null, index };
    })
    .sort((a, b) => {
      if (a.at !== null && b.at !== null) {
        if (a.at !== b.at) return a.at - b.at;
      } else if (a.at !== null) return -1;
      else if (b.at !== null) return 1;
      return a.index - b.index;
    });

  // Keep marks for starts a few seconds apart on the scale from landing on top
  // of each other. The gap shrinks only when the width cannot hold 12px per mark.
  const markGap = cycleLayouts.length > 1
    ? Math.min(12, (width - 40) / (cycleLayouts.length - 1))
    : 0;
  const cycleX = cycleLayouts.map((entry, index) => xForTime(entry.started, index, cycleLayouts.length));
  for (let i = 1; i < cycleX.length; i++) {
    cycleX[i] = Math.max(cycleX[i]!, cycleX[i - 1]! + markGap);
  }
  const rightEdge = width - 20;
  if (cycleX.length > 0 && cycleX[cycleX.length - 1]! > rightEdge) {
    cycleX[cycleX.length - 1] = rightEdge;
    for (let i = cycleX.length - 2; i >= 0; i--) {
      cycleX[i] = Math.min(cycleX[i]!, cycleX[i + 1]! - markGap);
    }
  }

  let marks = "";
  cycleLayouts.forEach((entry, index) => {
    const cycle = entry.cycle;
    const cx = cycleX[index]!;
    const x = cx.toFixed(1);
    const title = esc(`Cycle ${cycle.cycle}: ${cycle.status.replace("_", " ")}`);
    if (cycle.status === "failed") {
      const d = `M${(cx - 4).toFixed(1)} ${middle - 4}L${(cx + 4).toFixed(1)} ${middle + 4}M${(cx + 4).toFixed(1)} ${middle - 4}L${(cx - 4).toFixed(1)} ${middle + 4}`;
      marks += `<path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"><title>${title}</title></path>`;
    } else if (cycle.status === "replayed") {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.5"><title>${title}</title></circle>`;
    } else if (cycle.status === "in_progress") {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="2 2"><title>${title}</title></circle>`;
    } else {
      marks += `<circle cx="${x}" cy="${middle}" r="4.5" fill="var(--ink)"><title>${title}</title></circle>`;
    }
  });
  shift.restarts.forEach((restart, index) => {
    const x = xForTime(restart.at, index, shift.restarts.length).toFixed(1);
    const title = esc(`Restart at ${clock(restart.at, timeZone)}, ${restart.secondsSincePrevious}s after the previous event`);
    marks += `<path d="M${x} 4V40" stroke="var(--accent)" stroke-width="2"><title>${title}</title></path>`;
  });

  const captionParts = [`${shift.cyclesStarted} ${plural(shift.cyclesStarted, "cycle")}`];
  if (shift.cyclesReplayed > 0) captionParts.push(`${shift.cyclesReplayed} replayed`);
  if (shift.cyclesFailed > 0) captionParts.push(`${shift.cyclesFailed} failed`);
  if (shift.restarts.length > 0) captionParts.push(`${shift.restarts.length} ${plural(shift.restarts.length, "restart")}`);
  const caption = captionParts.join(", ");

  const startTime = Number.isFinite(firstMs) ? zonedTime(shift.firstStart!, timeZone, false) : "";
  const endTime = Number.isFinite(lastMs) ? clock(shift.lastEvent!, timeZone) : "";
  const scale = startTime !== "" && endTime !== ""
    ? `<div class="timeline-scale"><span>${esc(startTime)}</span><span>${esc(endTime)}</span></div>`
    : "";
  const swatch = (body: string) => `<svg class="swatch" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">${body}</svg>`;
  const legend = `<div class="legend" aria-label="Timeline legend">` +
    `<span>${swatch(`<circle cx="7" cy="7" r="4.5" fill="var(--ink)"/>`)}done</span>` +
    `<span>${swatch(`<circle cx="7" cy="7" r="4.5" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.5"/>`)}replayed</span>` +
    `<span>${swatch(`<path d="M2 2L12 12M12 2L2 12" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`)}failed</span>` +
    `<span>${swatch(`<path d="M7 1V13" stroke="var(--accent)" stroke-width="2"/>`)}restart</span>` +
    `</div>`;

  return `<figure class="timeline">${scale}<svg viewBox="0 0 ${width} 44" width="100%" height="44" role="img" aria-labelledby="timeline-title timeline-desc"><title id="timeline-title">Night timeline</title><desc id="timeline-desc">${esc(alt)}</desc><line x1="10" y1="${middle}" x2="${width - 10}" y2="${middle}" stroke="var(--ink)" stroke-opacity=".3"/>${marks}</svg>${legend}<figcaption>${esc(caption)}</figcaption></figure>`;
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
    parts.push(`<h2>Fixes</h2><ul>${s.fixes.map((x) => `<li><strong>${esc(x.findingId)}:</strong> branch <code>${esc(x.branch)}</code>, ${x.passed ? "ladder passed" : `refused at ${esc(x.stoppedAt ?? "setup")}`}${x.pullRequest ? `, pull request #${esc(String(x.pullRequest))}` : ""}; ${esc(fixAuthor(x))}; gate: ${esc(sentence(tidy(fixGate(x).text, 120)))} ${esc(sentence(tidy(x.detail, 120)))}</li>`).join("")}</ul>`);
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
      `<li><strong>SonarQube gate:</strong> ${esc(tidy(mainGate(s).text))}${s.sonarGate?.detail ? `; ${esc(tidy(s.sonarGate.detail))}` : ""}</li>` +
      `<li><strong>Belief index:</strong> ${esc(tidy(s.beliefs.detail))}</li>` +
      `<li><strong>VEX feed:</strong> <code>${esc(s.vexFile)}</code>; ${esc(tidy(s.vexctl.detail))}</li>` +
      `<li><strong>Grype:</strong> ${esc(tidy(s.grype.detail))}${s.grype.suppressed.length ? ` (suppressed: ${s.grype.suppressed.map((x) => esc(tidy(x))).join(", ")})` : ""}</li>` +
      `<li><strong>Estimated spend:</strong> $${esc(s.budget.spentUsd.toFixed(2))} of $${esc(s.budget.capUsd.toFixed(2))}; Tirion: ${esc(tidy(tirionRunDetail(s)))}</li>` +
      `</ul>`,
  );
  return parts.join("\n");
}

export function reportHtml(s: NightSummary, shift: ShiftFacts | null = null, timeZone?: string): string {
  const needs = needsItems(s);
  const wrong = wrongItems(s, shift, timeZone);
  const sleep = sleepLines(s);
  const crew = crewLines(s, shift);
  const shiftParts = shiftLines(s, shift, timeZone);
  const trouble = nightHadTrouble(s, shift);
  const needsHtml = needs.length === 0
    ? "<p>Nothing needs you.</p>"
    : `<ul class="needs">${needs.map((item) => `<li>${escWithCode(item)}</li>`).join("")}</ul>`;
  const wrongHtml = `<ul>${wrong.map((item) => `<li>${escWithCode(item)}</li>`).join("")}</ul>`;
  const changed = changedItems(s, shift, timeZone);
  const changedSection = changed.length === 0
    ? ""
    : `<section id="changed"><h2>Answers that changed</h2><ul>${changed.map((item) => `<li>${escWithCode(item)}</li>`).join("")}</ul></section>`;
  const disagreements = disagreementItems(s);
  const disagreementSection = disagreements.length === 0
    ? ""
    : `<section id="disagreements"><h2>Where the crew disagreed</h2><ul>${disagreements.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></section>`;
  const fixed = fixedItems(s);
  const fixedSection = fixed.length === 0
    ? ""
    : `<section id="fixed"><h2>Fixed since the last answer</h2><ul>${fixed.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></section>${"\n\t"}`;
  const learned = learnedItems(s);
  const lessonsSection = learned === null
    ? ""
    : `<section id="lessons"><h2>Learned tonight</h2>${learned.length === 0 ? "" : `<ul>${learned.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`}${lessonsStatus(s).map((line) => `<p>${esc(line)}</p>`).join("")}</section>${"\n\t"}`;
  const sleepHtml = sleep.length === 0
    ? "<p>No findings were cleared as not affected.</p>"
    : `<ul>${sleep.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
  const crewHtml = `<ul>${crew.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
  const shiftHtml = shiftParts.slice(0, -1).map((line) => `<p>${esc(line)}</p>`).join("") +
    `<p>Verify it yourself: <code>node bin/lucubra.ts verify --dir . --key keys/lucubra.pub</code></p>`;
  const voice = (text: string | null) => (text ? `<p class="voice">${esc(text)}</p>` : "");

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
.report-title{font-size:1.1rem;font-weight:700;margin:.4rem 0}
h1{font-size:2.15rem;line-height:1.2;border-bottom:2px solid var(--ink);padding-bottom:.4rem;overflow-wrap:anywhere}
h2{font-size:1.2rem;margin:1.6rem 0 .4rem}
h3{font-size:1.05rem;margin:1.2rem 0 .3rem}
p{margin:.4rem 0}
ul{padding-left:1.2rem}
li{margin:.25rem 0}
.voice{color:var(--muted);font-size:.95rem;font-style:italic}
.needs{list-style:none;padding:0;overflow-wrap:anywhere}
.needs li{position:relative;padding-left:1.4rem;margin:.35rem 0}
.needs li::before{content:"";position:absolute;left:0;top:.45em;width:.7em;height:.7em;border:1px solid var(--accent)}
#needs{min-width:0}
#needs h2{color:var(--accent)}
.muted{color:var(--muted)}
.timeline{margin:1rem 0}
.timeline>svg{display:block;width:100%;height:44px}
.timeline-scale{display:flex;justify-content:space-between;gap:.5rem;font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}
.legend{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .8rem;font-size:.8rem;color:var(--muted)}
.legend span{display:inline-flex;align-items:center;gap:.25rem}
.swatch{flex:none}
.timeline figcaption{font-size:.85rem;color:var(--muted)}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.92rem}
th,td{border-bottom:1px solid var(--rule);padding:.35rem;text-align:left;vertical-align:top}
tr.why td{color:var(--muted);font-size:.9em;border-bottom:2px solid var(--rule)}
.affected td:nth-child(4),.under_investigation td:nth-child(4){color:var(--accent);font-weight:600}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
details{border-top:1px solid var(--rule);margin-top:1.5rem;padding-top:.5rem}
summary{cursor:pointer;font-weight:700;font-size:1.2rem}
@media (max-width:375px){main{padding:1rem .75rem 2rem}.report-title{font-size:1rem}h1{font-size:1.55rem}h2{font-size:1.1rem}.timeline-scale{font-size:.72rem}.legend{gap:.25rem .55rem;font-size:.72rem}}
@media print{:root{--paper:#fff;--ink:#000;--muted:#333;--accent:#7a4000;--rule:#bbb}body{background:#fff;color:#000}main{max-width:none;padding:0}details>*{display:block!important}summary{display:none}.timeline{break-inside:avoid}}
</style></head><body>
<main>
<header><p class="report-title">Lucubra morning report, ${esc(s.date)}</p><p class="muted">Commit <code>${esc(s.baseSha.slice(0, 7))}</code>, generated ${esc(stamp(s.generatedAt, timeZone))}.</p></header>
<section id="headline"><h1>${esc(headline(s, shift))}</h1></section>
${timelineHtml(shift, timeZone)}
<section id="needs"><h2>Needs you</h2>${voice(needsVoice(s, needs.length, trouble))}${needsHtml}</section>
${changedSection}
<section id="wrong"><h2>What went wrong</h2>${voice(wrongVoice(wrong))}${wrongHtml}</section>
${disagreementSection}
${fixedSection}${lessonsSection}<section id="sleep"><h2>What we let you sleep through</h2>${voice(sleepVoice(s, trouble))}${sleepHtml}</section>
<section id="crew"><h2>Who did what</h2>${voice(crewVoice(s, shift))}${crewHtml}</section>
<section id="shift"><h2>The shift</h2>${voice(shiftVoice(s, shift))}${shiftHtml}</section>
<details><summary>Full evidence</summary>${evidenceHtml(s)}</details>
</main>
</body></html>
`);
}

export function writeReport(root: string, s: NightSummary, timeZone?: string): string[] {
  const date = nightLabel(s.date);
  const dir = join(root, "report");
  mkdirSync(dir, { recursive: true });
  const runFile = join(root, "runs", `${date}.jsonl`);
  const shift = existsSync(runFile) ? readShift(readFileSync(runFile, "utf8")) : null;
  writeFileSync(join(dir, `${date}.md`), reportMarkdown(s, shift, timeZone));
  writeFileSync(join(dir, `${date}.html`), reportHtml(s, shift, timeZone));
  writeFileSync(join(dir, `${date}.txt`), reportText(s, shift, date, timeZone));
  return [`report/${date}.md`, `report/${date}.html`, `report/${date}.txt`];
}
