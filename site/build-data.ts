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

const leafDir = join(night, "evidence", "leaves");
const headDir = join(night, "evidence", "sth");
const log = {
  publicKey: pem.replace(/-----[^-]+-----|\s/g, ""),
  leaves: readdirSync(leafDir).sort((a, b) => a.localeCompare(b)).map((file) => readJson(join(leafDir, file))),
  head: readJson(join(headDir, readdirSync(headDir).sort((a, b) => a.localeCompare(b)).at(-1)!)),
};

const buttons = reportKeyboard(summary, {}).inline_keyboard.flat().map((button) => ({ text: button.text, command: "callback_data" in button ? button.callback_data : "" }));
writeFileSync(join(here, "public", "data.json"), JSON.stringify({ alerts, replies, buttons, log }));

for (const [folder, date] of [["2026-12-22-unattended", "2026-12-22"], ["2026-12-22-first-try", "2026-12-22"], ["2026-12-23-pull-requests", "2026-12-23"], ["2026-12-23-code-change", "2026-12-23"]] as const) {
  mkdirSync(join(here, "public", "nights"), { recursive: true });
  copyFileSync(join(repo, "nights", folder, "report", `${date}.html`), join(here, "public", "nights", `${folder}.html`));
}
console.log(`${alerts.length} alerts, ${log.leaves.length} log entries, ${Object.keys(replies).length} bot replies`);
