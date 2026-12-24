#!/usr/bin/env node
/**
 * Lucubra command line. Subcommands are added as their PLAN.md tasks land.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadPublicKey } from "../src/audit/dsse.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { asofCommand, nightCommand, plugTestCommand, reportCommand, serveCommand } from "../src/cli/commands.ts";
import { approvalsCommand } from "../src/cli/approvals.ts";
import { telegramCommand } from "../src/cli/telegram.ts";
import { lessonsCommand } from "../src/cli/lessons.ts";
import { confinePath } from "../src/util/safe-path.ts";

const USAGE = `usage: lucubra <command> [options]

commands:
  verify   check the evidence log: signatures, tree heads, consistency, inclusion, withdrawals
           --dir <path>   folder that holds evidence/ (default: .)
           --key <path>   trusted public key (default: keys/lucubra.pub)
           --repo <path>  target repo checkout, to check fixed commits are on main
           --main <ref>   branch for that check (default: main)
           --json         print the report as JSON
  night    run the overnight desk on Omega's durable journal (resumes after a kill)
           --root <path>          repo root with lucubra.config.json (default: .)
           --key <path>           signing key (default: $LUCUBRA_KEY or ~/.lucubra/lucubra.key)
           --osv-json <file>      saved OSV-Scanner JSON instead of a live scan
           --hours <n>            keep cycling until n hours after the night started (default: 0, one cycle)
           --interval-min <n>     minutes between cycles (default: 30)
           --budget-usd <n>       spend cap for Tirion work (default: from config)
           --tirion auto|on|off   add the Tirion refuter when signed in (default: auto)
           --telegram auto|on|off deliver the morning report when credentials exist (default: auto)
           --offline              skip the KEV and EPSS downloads
           --pull                 git pull --ff-only before each cycle
           --fix off|local|pr     upgrade affected packages on a local branch through the ladder,
                                  and with pr also push it and open a pull request (default: local)
           --jelly-bin <path>     Jelly binary if it is not on PATH (or set LUCUBRA_JELLY)
           --date <YYYY-MM-DD>    night to run or resume (default: the UTC date six hours ago)
  asof     rebuild the belief index from the signed log, then show what held at a past instant
           --root <path> --id <advisory> --at <ISO time>
           --history              print every belief for the advisory, oldest first
           (uses only keys/lucubra.pub under --root; no private key is read)
  serve    start the signed SonarQube webhook listener on 127.0.0.1
           --root <path> --port <n> (default: 8787) --key <path>
           --osv-json <file> --offline --tirion auto|on|off --fix off|local|pr
           (needs LUCUBRA_WEBHOOK_SECRET; a SUCCESS analysis for sonar.projectKey runs one night)
  report   rebuild report/<date>.md and .html from runs/<date>.summary.json
           --root <path> --date <YYYY-MM-DD>
  telegram pair a bot, deliver a finished night, or answer read-only questions
           setup [--voice] | send --root <path> --date <YYYY-MM-DD> [--no-voice]
           listen --root <path> [--date <YYYY-MM-DD>]
  approvals review the merge inbox, or approve one exact pull request at a terminal
           list | approve <id> | reject <id> --reason <text> --root <path>
  plug-test kill a night with SIGKILL mid-step, restart it, check nothing was duplicated
           --root <path> --key <path> --osv-json <file> --offline --step <id> (default: record)
  lessons  show lessons carried from earlier nights, and undo one dream cycle
           --root <path> (default: .) --json
           --undo-dream <id>  restore the store to before that dream
`;

function verifyCommand(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: "string", default: "." },
      key: { type: "string", default: "keys/lucubra.pub" },
      repo: { type: "string" },
      main: { type: "string", default: "main" },
      json: { type: "boolean", default: false },
    },
    strict: true,
  });
  let dir: string;
  let keyFile: string;
  let repo: string | undefined;
  try {
    dir = confinePath(values.dir!, "--dir");
    keyFile = confinePath(values.key!, "--key");
    repo = values.repo !== undefined ? confinePath(values.repo, "--repo") : undefined;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const key = loadPublicKey(readFileSync(keyFile, "utf8"));
  const report = verifyLog(dir, [key], { repoDir: repo, mainRef: values.main });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.ok ? "PASS" : "FAIL"}: ${report.leaves} leaves, ${report.treeHeads} tree heads`);
    for (const f of report.failures) console.log(`  fail: ${f}`);
    for (const w of report.warnings) console.log(`  warn: ${w}`);
  }
  return report.ok ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "verify":
      return verifyCommand(rest);
    case "night":
      return nightCommand(rest);
    case "report":
      return reportCommand(rest);
    case "plug-test":
      return plugTestCommand(rest);
    case "asof":
      return asofCommand(rest);
    case "serve":
      return serveCommand(rest);
    case "lessons":
      return lessonsCommand(rest);
    case "telegram":
      return telegramCommand(rest);
    case "approvals":
      return approvalsCommand(rest);
    case undefined:
    case "help":
    case "--help":
      console.log(USAGE);
      return command === undefined ? 2 : 0;
    default:
      console.error(`unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
