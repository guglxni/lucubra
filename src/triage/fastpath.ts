/**
 * Fast path (PRD F2): a package that is dev-only, or absent from the
 * production bundle, is component_not_present with no model call.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { OracleVerdict, parseHandOff, type VexJustification } from "../contracts.ts";
import type { ScoutFinding } from "../scout/osv.ts";
import { repoPath } from "../util/paths.ts";

export interface FastPathContext {
  baseSha: string;
  now?: Date;
  /** Package names found in the production bundle (for example from an esbuild metafile). Omit when there is no bundle. */
  bundledPackages?: ReadonlySet<string>;
  /** Path of the bundle evidence (metafile) for the evidence reference. */
  bundleEvidence?: string;
  /** Checkout root; paths under it are written relative to it. */
  root?: string;
}

export interface FastPathResult {
  justification: Extract<VexJustification, "component_not_present">;
  verdict: OracleVerdict;
}

const PROD_GROUPS = new Set(["prod", "production", ""]);

function fileRef(path: string, root?: string): string {
  try {
    return `${repoPath(path, root)}#sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  } catch {
    return repoPath(path, root);
  }
}

export function isDevOnly(groups: readonly string[]): boolean {
  return groups.length > 0 && groups.includes("dev") && !groups.some((g) => PROD_GROUPS.has(g));
}

export function fastPath(sf: ScoutFinding, ctx: FastPathContext): FastPathResult | null {
  const pkg = sf.finding.package;
  if (!pkg) return null;
  const observedAt = (ctx.now ?? new Date()).toISOString();
  let detail: string | null = null;
  let evidenceRef = fileRef(sf.sourcePath, ctx.root);
  if (isDevOnly(sf.dependencyGroups)) {
    detail = `${pkg.name}@${pkg.version} is only in the dev dependency group of ${repoPath(sf.sourcePath, ctx.root)}; it is not shipped`;
  } else if (ctx.bundledPackages && !ctx.bundledPackages.has(pkg.name)) {
    detail = `${pkg.name}@${pkg.version} is in the lockfile but not in the production bundle`;
    if (ctx.bundleEvidence) evidenceRef = fileRef(ctx.bundleEvidence, ctx.root);
  }
  if (!detail) return null;
  const verdict = parseHandOff(
    OracleVerdict,
    { oracle: "fastpath", kind: "static_analysis", verdict: "not_reachable", evidenceRef, detail, observedAt, baseSha: ctx.baseSha },
    "triage.fastpath",
  );
  return { justification: "component_not_present", verdict };
}
