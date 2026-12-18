#!/usr/bin/env node
/**
 * Lucubra command line. Subcommands are added as their PLAN.md tasks land.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadPublicKey } from "../src/audit/dsse.ts";
import { verifyLog } from "../src/audit/verify.ts";

const USAGE = `usage: lucubra <command> [options]

commands:
  verify   check the evidence log: signatures, tree heads, consistency, inclusion, withdrawals
           --dir <path>   folder that holds evidence/ (default: .)
           --key <path>   trusted public key (default: keys/lucubra.pub)
           --repo <path>  target repo checkout, to check fixed commits are on main
           --main <ref>   branch for that check (default: main)
           --json         print the report as JSON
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

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  switch (command) {
    case "verify":
      return verifyCommand(rest);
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

process.exitCode = main(process.argv.slice(2));
