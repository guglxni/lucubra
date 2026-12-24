/**
 * Builds the site's data from the published nights, using Lucubra's own code.
 * The bot replies, the alerts and the signed log shown on the site are the real
 * ones: nothing on the page is typed in by hand. Run: node site/build-data.ts
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPublicKey } from "../src/audit/dsse.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { answer } from "../src/deliver/bot.ts";
import { loadReportInputs, reportKeyboard } from "../src/deliver/telegram.ts";
import { learnedItems, needsItems, reportMarkdown, wrongItems } from "../src/report/morning.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const night = join(repo, "nights", "2026-12-22-unattended");
const pem = readFileSync(join(repo, "keys", "lucubra.pub"), "utf8");
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

const { summary, shift } = loadReportInputs(night, "2026-12-22");
const verify = () => verifyLog(night, [loadPublicKey(pem)]);
const ask = (command: string): string[] => answer(command, summary, shift, verify, { repoUrl: "guglxni/lucubra" });

const replies: Record<string, string[]> = {};
for (const command of ["report", "needs", "wrong", "slept", "why", "verify", "help", "unknown"]) replies[command] = ask(command);
const severities = new Map([
  ["GHSA-35jh-r3h4-6jhm", "High"], ["GHSA-29mw-wpgm-hmr9", "Medium"], ["GHSA-xvch-5gv4-984h", "Critical"],
  ["GHSA-r5fr-rjxr-66jc", "High"], ["GHSA-c2qf-rxjj-qqgw", "High"], ["GHSA-xxjr-mmjv-4gpg", "Medium"], ["GHSA-rfgr-cjwv-66j6", "Medium"],
]);
/** Plain-word versions of the advisories' own titles on osv.dev. */
const PROBLEMS: Record<string, string> = {
  "GHSA-35jh-r3h4-6jhm": "Command injection through templates",
  "GHSA-29mw-wpgm-hmr9": "A slow pattern that can stall the app",
  "GHSA-xvch-5gv4-984h": "Prototype pollution",
  "GHSA-r5fr-rjxr-66jc": "Code injection through template imports",
  "GHSA-c2qf-rxjj-qqgw": "A slow version check that can stall the app",
  "GHSA-xxjr-mmjv-4gpg": "Prototype pollution in unset and omit",
  "GHSA-rfgr-cjwv-66j6": "A slow range check that can stall the app",
};
const alerts = summary.findings.map((finding) => {
  replies[`why ${finding.id}`] = ask(`why ${finding.id}`);
  return {
    id: finding.id,
    cve: finding.aliases?.[0] ?? "",
    package: finding.package,
    version: finding.version,
    severity: severities.get(finding.id) ?? "Unknown",
    real: finding.decision === "affected",
    checks: (finding.oracles ?? []).map(({ oracle, verdict, detail }) => ({ oracle, verdict, detail })),
  };
});

function readLog(root: string) {
  const newestLast = (folder: string): string[] => readdirSync(folder).sort((a, b) => a.localeCompare(b));
  const leafDir = join(root, "evidence", "leaves");
  const headDir = join(root, "evidence", "sth");
  return {
    publicKey: pem.replace(/-----[^-]+-----|\s/g, ""),
    leaves: newestLast(leafDir).map((file) => readJson(join(leafDir, file))),
    head: readJson(join(headDir, newestLast(headDir).at(-1)!)),
  };
}
const log = readLog(night);

const buttons = reportKeyboard(summary, {}).inline_keyboard.flat().map((button) => ({ text: button.text, command: "callback_data" in button ? button.callback_data : "" }));
writeFileSync(join(here, "public", "data.json"), JSON.stringify({ alerts, replies, buttons, log }));

/** What each night was, in one line. The page shows it under the headline. */
const NIGHTS = [
  { name: "2026-12-23-code-change", date: "2026-12-23", title: "The night the code changed", note: "This is a real run on my demo app. I added a risky route on purpose while it ran." },
  { name: "2026-12-23-debate", date: "2026-12-23", title: "The night with a second opinion", note: "This is a real 75-minute run on my demo app, the first where two Tirion agents tested what the others would clear." },
  { name: "2026-12-22-unattended", date: "2026-12-22", title: "The unattended night, six hours", note: "This is a real six-hour run on my demo app, with nobody at the keyboard." },
  { name: "2026-12-23-pull-requests", date: "2026-12-23", title: "The pull request night", note: "This is a real, short run on my demo app." },
  { name: "2026-12-22-first-try", date: "2026-12-22", title: "The first try, which failed", note: "This is a real run on my demo app. It failed four times before it worked." },
];
/** Checked by hand after the run, so it is marked as such on the page. */
const AFTERWARDS: Record<string, string> = {
  "2026-12-23-code-change/GHSA-xxjr-mmjv-4gpg": "I tested the objection afterwards. The danger is real, but the exact input Tirion gave does not work until its last characters are fixed.",
};
const TIME_ZONE = "Asia/Kolkata";
const clock = (iso: string): string => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE });
const CREW: Record<string, string> = { jelly: "Tracer", probe: "Prober", refuter: "Refuter", tirion_refuter: "Tirion" };

type Finding = (typeof summary.findings)[number];

function votesOn(finding: Finding) {
  return finding.oracles
    .filter(({ oracle, verdict }) => oracle in CREW && (verdict === "reachable" || verdict === "not_reachable"))
    .map(({ oracle, verdict, detail }) => ({ who: oracle === "tirion_refuter" && finding.debate ? "Defender and Challenger" : CREW[oracle]!, reachable: verdict === "reachable", detail: finding.debate?.challenger && oracle === "tirion_refuter" ? finding.debate.challenger.reason : detail.replace(/^refuted: /, "") }));
}

function disputesIn(name: string, findings: Finding[]) {
  return findings.flatMap((finding) => {
    const votes = votesOn(finding);
    const yes = votes.filter((vote) => vote.reachable);
    if (yes.length === 0 || yes.length === votes.length) return [];
    const title = yes.length === 1 ? `${yes[0]!.who} said yes. The others said no.` : "The crew disagreed.";
    return [{ id: finding.id, package: finding.package, title, votes, note: AFTERWARDS[`${name}/${finding.id}`] ?? "" }];
  });
}

function crewIn(markdown: string): string[][] {
  const section = markdown.split("## Who did what")[1]?.split("\n## ")[0] ?? "";
  return section.split("\n").filter((line) => line.startsWith("- ")).map((line) => {
    const colon = line.indexOf(": ");
    const what = line.slice(colon + 2);
    return [line.slice(2, colon), what.charAt(0).toUpperCase() + what.slice(1)];
  });
}

mkdirSync(join(here, "public", "nights"), { recursive: true });
for (const { name, date, note } of NIGHTS) {
  const root = join(repo, "nights", name);
  const { summary: found, shift: facts } = loadReportInputs(root, date);
  if (!facts) throw new Error(`${name} has no run log`);
  const plain = (text: string): string => text.replaceAll("`", "");
  const why = (finding: Finding): string => finding.decision === "affected"
    ? "The crew found a way for a caller to reach the weak code. It needs an upgrade."
    : plain(finding.reason.split(":")[0]!) + ".";
  const edition = {
    name, note,
    titles: Object.fromEntries(NIGHTS.map((night) => [night.name, night.title])),
    started: clock(facts.firstStart!), ended: clock(facts.lastEvent!),
    alarms: found.findings.map((finding) => ({ id: finding.id, problem: PROBLEMS[finding.id] ?? "A known weakness", cve: finding.aliases?.[0] ?? "", package: finding.package, version: finding.version, severity: severities.get(finding.id) ?? "Unknown", real: finding.decision === "affected", why: why(finding) })),
    changes: facts.changes.map((change) => ({ id: change.id, from: change.from, to: change.to, at: clock(change.ts), package: found.findings.find((finding) => finding.id === change.id)?.package ?? "" })),
    disputes: disputesIn(name, found.findings),
    learned: learnedItems(found) ?? [],
    needs: needsItems(found).map((item) => {
      // The request id and its command are for the owner's terminal, not for a reader.
      const text = item.replace(/^Approve merge request \S+ for/, "Approve the merge for").replace(/ Run `node bin\/lucubra\.ts approvals approve [^`]+`\./, "");
      const pullRequest = /pull request #(\d+)/.exec(text)?.[1];
      return { text: plain(text), pullRequest, url: pullRequest ? `https://github.com/guglxni/lucubra/pull/${pullRequest}` : "" };
    }),
    wrong: wrongItems(found, facts, TIME_ZONE).map(plain),
    crew: crewIn(reportMarkdown(found, facts, TIME_ZONE)),
    log: readLog(root),
  };
  writeFileSync(join(here, "public", "nights", `${name}.json`), JSON.stringify(edition));
  copyFileSync(join(root, "report", `${date}.html`), join(here, "public", "nights", `${name}.html`));
}
// Too many alarms to play one by one, so this night has a report page only.
copyFileSync(join(repo, "nights", "2026-12-23-json-server", "report", "2026-12-23.html"), join(here, "public", "nights", "2026-12-23-json-server.html"));
console.log(`${alerts.length} alerts, ${log.leaves.length} log entries, ${Object.keys(replies).length} bot replies, ${NIGHTS.length} nights`);
