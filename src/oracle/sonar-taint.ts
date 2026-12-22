/**
 * SonarQube taint oracle (PLAN T-034, R-IN-2).
 *
 * SonarQube analyses the app's own source, not the inside of a dependency.
 * A taint issue therefore says something about reachability only when its
 * sink line uses the advisory's package. No issue, no token or an API error
 * is "unknown", never "not_reachable".
 */
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { OracleVerdict, parseHandOff, type Finding } from "../contracts.ts";
import { fetchOpenIssues, type SonarFetch } from "../scout/sonar.ts";

const TAINT_REPOSITORIES = new Set(["jssecurity", "tssecurity"]);

/** Only the jssecurity and tssecurity rule repositories are taint rules. */
export function isTaintRule(rule: string): boolean {
  const colon = rule.indexOf(":");
  const repository = colon === -1 ? rule : rule.slice(0, colon);
  return TAINT_REPOSITORIES.has(repository);
}

/** True when the line mentions the package as a name, not as part of a longer identifier. */
export function lineUsesPackage(line: string, packageName: string): boolean {
  if (!packageName) return false;
  return new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(packageName)}(?![A-Za-z0-9_])`).test(line);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Bindings and named imports that bring the package into a source file. */
function packageBindings(text: string, packageName: string): { bindings: Set<string>; names: Set<string> } {
  const pkg = escapeRegExp(packageName);
  const bindings = new Set<string>();
  const names = new Set<string>();
  for (const m of text.matchAll(new RegExp(`import\\s+(?:\\*\\s+as\\s+)?(\\w+)\\s*(?:,\\s*\\{[^}]*\\})?\\s*from\\s*["']${pkg}(?:/[^"']*)?["']`, "g"))) bindings.add(m[1]!);
  for (const m of text.matchAll(new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*require\\(\\s*["']${pkg}(?:/[^"']*)?["']\\s*\\)`, "g"))) bindings.add(m[1]!);
  for (const m of text.matchAll(new RegExp(`import\\s*(?:\\w+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*["']${pkg}(?:/[^"']*)?["']`, "g"))) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (name) names.add(name);
    }
  }
  for (const m of text.matchAll(new RegExp(`(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*require\\(\\s*["']${pkg}(?:/[^"']*)?["']\\s*\\)`, "g"))) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s*:\s*/)[0];
      if (name) names.add(name);
    }
  }
  return { bindings, names };
}

function linesUsingPackage(targetDir: string, file: string, range: [number, number], packageName: string): number[] {
  const root = resolve(targetDir);
  const path = resolve(root, file);
  if (path !== root && !path.startsWith(root + sep)) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const lines = text.split(/\r?\n/);
  const { bindings, names } = packageBindings(text, packageName);
  const uses = (line: string) => {
    if (lineUsesPackage(line, packageName)) return true;
    for (const b of bindings) if (new RegExp(`\\b${escapeRegExp(b)}\\s*(?:\\.|\\?\\.|\\()`).test(line)) return true;
    for (const n of names) if (new RegExp(`\\b${escapeRegExp(n)}\\s*\\(`).test(line)) return true;
    return false;
  };
  const hits: number[] = [];
  const from = Math.max(1, range[0]);
  const to = Math.min(lines.length, range[1]);
  for (let n = from; n <= to; n++) if (uses(lines[n - 1]!)) hits.push(n);
  return hits;
}

export interface TaintVerdictContext {
  baseSha: string;
  now: Date;
  /** App checkout used to read the lines a SonarQube issue points at. Defaults to cwd. */
  targetDir?: string;
  /** Hash of the canonical api/issues/search response, from scout/sonar.ts. */
  responseSha256?: string;
  projectKey?: string;
  branch?: string;
}

function where(ctx: TaintVerdictContext): string {
  if (!ctx.projectKey) return "";
  return ` for ${ctx.projectKey}${ctx.branch ? ` branch ${ctx.branch}` : ""}`;
}

/** Turn SonarQube findings from scout/sonar.ts into an honest verdict. */
export function sonarTaintFromFindings(f: Finding, sonarFindings: readonly Finding[], ctx: TaintVerdictContext): OracleVerdict {
  const base = {
    oracle: "sonar_taint" as const,
    kind: "static_analysis" as const,
    observedAt: ctx.now.toISOString(),
    baseSha: ctx.baseSha,
  };
  const evidenceRef = ctx.responseSha256 ? `sonar:sha256:${ctx.responseSha256}` : "sonar:no-response";
  const taint = sonarFindings.filter((s) => s.source === "sonarqube" && isTaintRule(s.rule ?? ""));
  if (taint.length === 0) {
    return parseHandOff(
      OracleVerdict,
      { ...base, verdict: "unknown", evidenceRef, detail: `SonarQube reported no taint issues${where(ctx)}` },
      "oracle.sonar-taint",
    );
  }

  const packageName = f.package?.name;
  if (!packageName) {
    return parseHandOff(
      OracleVerdict,
      {
        ...base,
        verdict: "unknown",
        evidenceRef,
        detail: `SonarQube reported ${taint.length} taint issue(s), but the advisory has no npm package to match`,
      },
      "oracle.sonar-taint",
    );
  }

  const targetDir = ctx.targetDir ?? process.cwd();
  for (const issue of taint) {
    if (!issue.file || !issue.lines) continue;
    const hits = linesUsingPackage(targetDir, issue.file, issue.lines, packageName);
    if (hits.length) {
      return parseHandOff(
        OracleVerdict,
        {
          ...base,
          verdict: "reachable",
          evidenceRef,
          detail: `SonarQube taint issue ${issue.id} (${issue.rule}) at ${issue.file}:${hits.join(",")} uses ${packageName}`,
        },
        "oracle.sonar-taint",
      );
    }
  }

  return parseHandOff(
    OracleVerdict,
    {
      ...base,
      verdict: "unknown",
      evidenceRef,
      detail: `SonarQube reported ${taint.length} taint issue(s), but none on a line that uses ${packageName}`,
    },
    "oracle.sonar-taint",
  );
}

export interface SonarTaintOptions extends TaintVerdictContext {
  projectKey: string;
  token?: string;
  fetchText?: SonarFetch;
  base?: string;
  pageSize?: number;
  maxPages?: number;
}

function redact(text: string, token: string): string {
  return token ? text.split(token).join("[redacted]") : text;
}

/**
 * Fetch the project's open issues and turn them into an OracleVerdict.
 * Missing token or an API error is "unknown" with the reason, and the token
 * is redacted from any error text before it reaches the verdict.
 */
export async function sonarTaintVerdict(f: Finding, opts: SonarTaintOptions): Promise<OracleVerdict> {
  const base = {
    oracle: "sonar_taint" as const,
    kind: "static_analysis" as const,
    observedAt: opts.now.toISOString(),
    baseSha: opts.baseSha,
  };
  const token = opts.token?.trim();
  if (!token) {
    return parseHandOff(
      OracleVerdict,
      {
        ...base,
        verdict: "unknown",
        evidenceRef: "sonar:no-token",
        detail: "SonarQube token is not set, so taint issues were not queried",
      },
      "oracle.sonar-taint",
    );
  }

  try {
    const result = await fetchOpenIssues({
      projectKey: opts.projectKey,
      branch: opts.branch,
      token,
      fetchText: opts.fetchText,
      base: opts.base,
      pageSize: opts.pageSize,
      maxPages: opts.maxPages,
    });
    return sonarTaintFromFindings(f, result.findings, { ...opts, responseSha256: result.responseSha256 });
  } catch (e) {
    return parseHandOff(
      OracleVerdict,
      {
        ...base,
        verdict: "unknown",
        evidenceRef: "sonar:error",
        detail: `SonarQube issues request failed: ${redact(e instanceof Error ? e.message : String(e), token)}`,
      },
      "oracle.sonar-taint",
    );
  }
}