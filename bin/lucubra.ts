#!/usr/bin/env node
/**
 * Lucubra command line. Subcommands are added as their PLAN.md tasks land.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadPublicKey } from "../src/audit/dsse.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { nightCommand, plugTestCommand, reportCommand } from "../src/cli/commands.ts";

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
           --offline              skip the KEV and EPSS downloads
           --pull                 git pull --ff-only before each cycle
           --fix off|local|pr     upgrade affected packages on a local branch through the ladder,
                                  and with pr also push it and open a pull request (default: local)
           --jelly-bin <path>     Jelly binary if it is not on PATH (or set LUCUBRA_JELLY)
           --date <YYYY-MM-DD>    night to run or resume (default: the UTC date six hours ago)
  report   rebuild report/<date>.md and .html from runs/<date>.summary.json
           --root <path> --date <YYYY-MM-DD>
  plug-test kill a night with SIGKILL mid-step, restart it, check nothing was duplicated
           --root <path> --key <path> --osv-json <file> --offline --step <id> (default: record)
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
  const key = loadPublicKey(readFileSync(values.key!, "utf8"));
  const report = verifyLog(values.dir!, [key], { repoDir: values.repo, mainRef: values.main });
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
