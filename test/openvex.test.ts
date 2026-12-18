import { describe, expect, it } from "vitest";
import { Finding } from "../src/contracts.ts";
import {
  buildVexDocument,
  buildVexStatement,
  checkLucubraRules,
  formatStatusNotes,
  npmPurl,
  parseStatusNotes,
  serializeVex,
  VexDocument,
} from "../src/vex/openvex.ts";

const lodash = Finding.parse({
  source: "osv",
  id: "GHSA-35jh-r3h4-6jhm",
  aliases: ["CVE-2021-23337"],
  severity: "7.2",
  package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
});
const product = "pkg:github/guglxni/lucubra-target@a1b2c3d";
const notes = { evidence: ["jelly:sha256:" + "a".repeat(64), "probe:probes/GHSA-35jh-r3h4-6jhm", "refuter:failed"], receiptLeaf: 42, supersedes: null };

function notAffected() {
  return buildVexStatement({
    statementId: "lc-stmt:GHSA-35jh-r3h4-6jhm:a1b2c3d",
    finding: lodash,
    product,
    status: "not_affected",
    justification: "vulnerable_code_not_in_execute_path",
    impactStatement: "The app imports lodash only for get(); no public entry point reaches template().",
    assessedAt: "2026-12-21T02:11:40Z",
    notes,
  });
}

const doc = (statements = [notAffected()]) =>
  buildVexDocument(statements, {
    id: "https://github.com/guglxni/lucubra/vex/lucubra.openvex.json#2026-12-21",
    author: "Lucubra <lucubra@users.noreply.github.com>",
    publishedAt: "2026-12-21T02:14:09Z",
    version: 4,
  });

describe("status notes", () => {
  it("round-trips the evidence format", () => {
    const s = formatStatusNotes(notes);
    expect(s).toBe(`evidence: ${notes.evidence.join(", ")}; receipt leaf 000042; supersedes none`);
    expect(parseStatusNotes(s)).toEqual(notes);
    expect(parseStatusNotes("looks fine to me")).toBeNull();
  });
});

describe("OpenVEX document", () => {
  it("builds the DESIGN section 3 example and passes the rules", () => {
    const d = doc();
    expect(d["@context"]).toBe("https://openvex.dev/ns/v0.2.0");
    expect(d.statements[0]!.products[0]!.subcomponents).toEqual([{ "@id": "pkg:npm/lodash@4.17.20" }]);
    expect(checkLucubraRules(d)).toEqual([]);
    expect(VexDocument.parse(JSON.parse(serializeVex(d)))).toEqual(d);
  });

  it("encodes scoped npm names in purls", () => {
    expect(npmPurl("@scope/pkg", "1.0.0")).toBe("pkg:npm/%40scope/pkg@1.0.0");
  });

  it("flags not_affected without an impact statement or evidence", () => {
    const s = { ...notAffected(), impact_statement: undefined, status_notes: formatStatusNotes({ evidence: [], receiptLeaf: null, supersedes: null }) };
    const problems = checkLucubraRules(doc([s]));
    expect(problems.join("\n")).toMatch(/impact_statement/);
    expect(problems.join("\n")).toMatch(/needs evidence/);
    expect(problems.join("\n")).toMatch(/receipt leaf/);
  });

  it("flags affected without an action statement and a justification on another status", () => {
    const affected = buildVexStatement({ statementId: "lc-stmt:GHSA-r5fr-rjxr-66jc:a1b2c3d", finding: { ...lodash, id: "GHSA-r5fr-rjxr-66jc" }, product, status: "affected", assessedAt: "2026-12-21T02:12:00Z", notes });
    const fixed = { ...notAffected(), "@id": "lc-stmt:GHSA-x:a1b2c3d", status: "fixed" as const };
    const problems = checkLucubraRules(doc([affected, fixed]));
    expect(problems.join("\n")).toMatch(/affected needs action_statement/);
    expect(problems.join("\n")).toMatch(/justification is only for not_affected/);
  });

  it("flags a statement assessed after publication, duplicates and unresolved evidence", () => {
    const late = { ...notAffected(), timestamp: "2026-12-21T03:00:00Z" };
    const problems = checkLucubraRules(doc([notAffected(), late]), new Set(["refuter:failed"]));
    expect(problems.join("\n")).toMatch(/assessed after/);
    expect(problems.join("\n")).toMatch(/duplicate statement id/);
    expect(problems.join("\n")).toMatch(/jelly:sha256:a+ does not resolve/);
  });

  it("rejects a wrong context or an unknown justification at parse time", () => {
    expect(VexDocument.safeParse({ ...doc(), "@context": "https://openvex.dev/ns/v0.1.0" }).success).toBe(false);
    expect(() => buildVexStatement({ statementId: "lc-stmt:GHSA-x:a1b2c3d", finding: lodash, product, status: "not_affected", justification: "trust_me" as never, assessedAt: "2026-12-21T02:00:00Z", notes })).toThrow();
  });
});
