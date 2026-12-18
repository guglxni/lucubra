#!/usr/bin/env node
// T-003: import every Omega name the design relies on and print what is missing.
// Names come from DESIGN section 6 and ARCHITECTURE section 3.
const wanted = {
  "@future-agi/omega-core": [
    "createGroundTruthContract",
    "createGroundTruthReceipt",
    "createRealityHarness",
    "decidePromotion",
    "defineWorkflow",
    "DurableRunController",
    "SqliteDurableRunStore",
    "defineCrew",
    "createSpendBudgetLedger",
  ],
  "@future-agi/omega-memory": ["createGroundTruthContract", "createGroundTruthReceipt"],
};

const missing = [];
for (const [pkg, names] of Object.entries(wanted)) {
  let mod;
  try {
    mod = await import(pkg);
  } catch (err) {
    missing.push(`${pkg}: cannot import (${err.message})`);
    continue;
  }
  for (const n of names) if (!(n in mod)) missing.push(`${pkg}: ${n}`);
}
if (missing.length === 0) console.log("all present");
else {
  console.log(missing.join("\n"));
  process.exitCode = 1;
}
