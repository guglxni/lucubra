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
import { symbolsFor } from "../scout/symbols.ts";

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

export interface PackageBindings {
  /** Default imports and plain require: callable, and entry points hang off them. */
  values: Set<string>;
  /** Namespace imports and submodule defaults: entry points hang off them. */
  namespaces: Set<string>;
  /** Local name to exported name, for named imports and destructured require. */
  named: Map<string, string>;
  /** Local name to the submodule path of a default import or require. */
  submodules: Map<string, string>;
}

function emptyBindings(): PackageBindings {
  return { values: new Set(), namespaces: new Set(), named: new Map(), submodules: new Map() };
}

export function namedPairs(clause: string, separator: "as" | ":"): [string, string][] {
  const pairs: [string, string][] = [];
  for (const raw of clause.split(",")) {
    let part = raw.trim();
    const eq = part.indexOf("=");
    if (eq !== -1) part = part.slice(0, eq).trim();
    if (!part || /^type\b/.test(part)) continue;
    const aliased = separator === "as"
      ? /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part)
      : /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/.exec(part);
    if (aliased) pairs.push([aliased[1]!, aliased[2]!]);
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) pairs.push([part, part]);
  }
  return pairs;
}

function importClauseBindings(clause: string, out: PackageBindings): void {
  let rest = clause.trim();
  if (/^type\s+/.test(rest)) return;
  const open = rest.indexOf("{");
  if (open !== -1) {
    const close = rest.indexOf("}", open);
    if (close === -1) return;
    for (const [imported, local] of namedPairs(rest.slice(open + 1, close), "as")) {
      if (imported === "default") out.values.add(local);
      else out.named.set(local, imported);
    }
    rest = `${rest.slice(0, open)} ${rest.slice(close + 1)}`;
  }
  const defaultName = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(rest.trim());
  if (defaultName) out.values.add(defaultName[1]!);
  const namespace = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(rest);
  if (namespace) out.namespaces.add(namespace[1]!);
}

/**
 * Replace comments, strings, template literals and regex literals with spaces,
 * preserving offsets and newlines. Binding scans use the original text, but
 * only matches that start in this mask are real code.
 */
export function maskNonCode(text: string): string {
  const out = text.split("");
  const blank = (i: number) => {
    if (text[i] !== "\n" && text[i] !== "\r") out[i] = " ";
  };
  const regexCanStart = (slash: number): boolean => {
    let j = slash - 1;
    while (j >= 0 && /\s/.test(text[j]!)) j--;
    if (j < 0) return true;
    if ("([{=,:;!&|?+-*%^~<>".includes(text[j]!)) return true;
    // The longest keyword is 10 characters; 32 is enough to tell it from a longer word.
    let start = j + 1;
    while (start > 0 && j + 1 - start < 32 && /[A-Za-z]/.test(text[start - 1]!)) start--;
    const word = text.slice(start, j + 1);
    return ["return", "case", "throw", "else", "do", "typeof", "instanceof", "in", "of", "yield", "await", "delete", "void", "new"].includes(word);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      blank(i); blank(i + 1); i += 2;
      while (i < text.length && text[i] !== "\n") { blank(i); i++; }
      continue;
    }
    if (c === "/" && next === "*") {
      blank(i); blank(i + 1); i += 2;
      while (i < text.length) {
        if (text[i] === "*" && text[i + 1] === "/") { blank(i); blank(i + 1); i += 2; break; }
        blank(i); i++;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      blank(i); i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          blank(i);
          if (text[i + 1] !== undefined && text[i + 1] !== "\n" && text[i + 1] !== "\r") blank(i + 1);
          i += 2;
          continue;
        }
        if (text[i] === quote) { blank(i); i++; break; }
        blank(i); i++;
      }
      continue;
    }
    if (c === "/" && regexCanStart(i)) {
      blank(i); i++;
      let inClass = false;
      while (i < text.length && text[i] !== "\n") {
        if (text[i] === "\\") {
          blank(i);
          if (text[i + 1] !== undefined) blank(i + 1);
          i += 2;
          continue;
        }
        blank(i);
        if (text[i] === "[") inClass = true;
        else if (text[i] === "]") inClass = false;
        else if (text[i] === "/" && !inClass) {
          i++;
          while (i < text.length && /[A-Za-z]/.test(text[i]!)) { blank(i); i++; }
          break;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join("");
}

/** Return the submodule path, "" for the package itself, or null when it is another package. */
function packageSubpath(specifier: string, packageName: string): string | null {
  if (specifier === packageName) return "";
  const prefix = `${packageName}/`;
  return specifier.startsWith(prefix) ? specifier.slice(prefix.length) : null;
}

/**
 * Linear scan for `import <clause> from "<specifier>"`. The clause may span
 * lines but not quotes or semicolons, exactly like the regex it replaces.
 */
function importMatches(text: string): { index: number; clause: string; specifier: string }[] {
  const out: { index: number; clause: string; specifier: string }[] = [];
  const re = /\bimport\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = re.lastIndex;
    let i = start;
    let matched: { index: number; clause: string; specifier: string } | null = null;
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"' || c === "'" || c === ";") break;
      if (c === "f" && i > start && text.startsWith("from", i) && /\s/.test(text[i - 1]!)) {
        let j = i + 4;
        while (j < text.length && /\s/.test(text[j]!)) j++;
        const quote = text[j];
        if (quote === '"' || quote === "'") {
          let k = j + 1;
          while (k < text.length && text[k] !== '"' && text[k] !== "'") k++;
          if (k < text.length && k > j + 1) {
            matched = { index: m.index, clause: text.slice(start, i).trimEnd(), specifier: text.slice(j + 1, k) };
            re.lastIndex = k + 1;
          }
          break;
        }
      }
      i++;
    }
    if (matched) {
      out.push(matched);
      continue;
    }
    if (i >= text.length) break;
    // No import between the prefix and this quote or semicolon can match either.
    re.lastIndex = i + 1;
  }
  return out;
}

/** Bindings and named imports that bring the package into a source file. */
export function packageBindings(text: string, codeMask: string, packageName: string): PackageBindings {
  const out = emptyBindings();
  const startsInCode = (index: number) => index >= 0 && /[A-Za-z_$]/.test(codeMask[index] ?? "");
  for (const m of importMatches(text)) {
    if (!startsInCode(m.index)) continue;
    const subpath = packageSubpath(m.specifier, packageName);
    if (subpath === null) continue;
    const bindings = emptyBindings();
    importClauseBindings(m.clause, bindings);
    if (subpath !== "") {
      for (const local of bindings.values) { bindings.values.delete(local); bindings.namespaces.add(local); bindings.submodules.set(local, subpath); }
    }
    for (const b of bindings.values) out.values.add(b);
    for (const b of bindings.namespaces) out.namespaces.add(b);
    for (const [local, imported] of bindings.named) out.named.set(local, imported);
    for (const [local, path] of bindings.submodules) out.submodules.set(local, path);
  }
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    if (!startsInCode(m.index)) continue;
    const subpath = packageSubpath(m[2]!, packageName);
    if (subpath === null) continue;
    if (subpath === "") out.values.add(m[1]!);
    else {
      out.namespaces.add(m[1]!);
      out.submodules.set(m[1]!, subpath);
    }
  }
  for (const m of text.matchAll(/\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    if (!startsInCode(m.index)) continue;
    if (packageSubpath(m[2]!, packageName) === null) continue;
    for (const [imported, local] of namedPairs(m[1]!, ":")) {
      if (imported === "default") out.values.add(local);
      else out.named.set(local, imported);
    }
  }
  return out;
}

function isSpaceCode(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function skipSpaces(text: string, index: number): number {
  let i = index;
  while (i < text.length && isSpaceCode(text.charCodeAt(i))) i++;
  return i;
}

function isIdentifierChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x24
  );
}

/** The `(?<![A-Za-z0-9_$.])` boundary before a binding in the old pattern. */
function hasBindingBoundary(line: string, index: number): boolean {
  if (index === 0) return true;
  const before = line.charCodeAt(index - 1);
  return !(isIdentifierChar(before) || before === 0x2e);
}

/** `\s*(?:\?\s*\.\s*)?\(` after a binding or entry point. */
function callFollows(line: string, index: number): boolean {
  let i = skipSpaces(line, index);
  if (line[i] === "?") {
    i = skipSpaces(line, i + 1);
    if (line[i] !== ".") return false;
    i = skipSpaces(line, i + 1);
  }
  return line[i] === "(";
}

function directCall(line: string, local: string): boolean {
  if (!local) return false;
  let from = 0;
  while (from <= line.length - local.length) {
    const at = line.indexOf(local, from);
    if (at === -1) return false;
    if (hasBindingBoundary(line, at) && callFollows(line, at + local.length)) return true;
    from = at + 1;
  }
  return false;
}

function propertyCall(line: string, object: string, entryPoint: string): boolean {
  if (!object || !entryPoint) return false;
  let from = 0;
  while (from <= line.length - object.length) {
    const at = line.indexOf(object, from);
    if (at === -1) return false;
    if (!hasBindingBoundary(line, at)) {
      from = at + 1;
      continue;
    }
    let i = skipSpaces(line, at + object.length);
    if (line[i] === "?") {
      i = skipSpaces(line, i + 1);
      if (line[i] !== ".") {
        from = at + 1;
        continue;
      }
      i = skipSpaces(line, i + 1);
    } else {
      if (line[i] !== ".") {
        from = at + 1;
        continue;
      }
      i = skipSpaces(line, i + 1);
    }
    if (!line.startsWith(entryPoint, i)) {
      from = at + 1;
      continue;
    }
    const after = i + entryPoint.length;
    const next = line.charCodeAt(after);
    if (!Number.isNaN(next) && isIdentifierChar(next)) {
      from = at + 1;
      continue;
    }
    if (callFollows(line, after)) return true;
    from = at + 1;
  }
  return false;
}

function callsEntryPoint(line: string, bindings: PackageBindings, entryPoint: string): boolean {
  if (entryPoint === "default") {
    for (const local of bindings.values) if (directCall(line, local)) return true;
    return false;
  }
  for (const local of bindings.values) if (propertyCall(line, local, entryPoint)) return true;
  for (const local of bindings.namespaces) if (propertyCall(line, local, entryPoint)) return true;
  for (const [local, imported] of bindings.named) if (imported === entryPoint && directCall(line, local)) return true;
  for (const [local, subpath] of bindings.submodules) if (subpath === entryPoint && directCall(line, local)) return true;
  return false;
}

/** SonarQube paths start at the project root; the oracle reads files from the target app's folder. */
export function fileInTarget(file: string, targetPath?: string): string {
  const stripped = targetPath ? targetPath.replace(/^\.\//, "") : "";
  let end = stripped.length;
  while (end > 0 && stripped[end - 1] === "/") end--;
  const prefix = targetPath ? `${stripped.slice(0, end)}/` : "";
  return prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file;
}

function linesCallingEntryPoints(
  targetDir: string,
  file: string,
  range: [number, number],
  packageName: string,
  entryPoints: readonly string[],
): { line: number; entryPoints: string[] }[] {
  const root = resolve(targetDir);
  const path = resolve(root, file);
  if (path !== root && !path.startsWith(root + sep)) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const code = maskNonCode(text);
  const lines = code.split(/\r?\n/);
  const bindings = packageBindings(text, code, packageName);
  const hits: { line: number; entryPoints: string[] }[] = [];
  const from = Math.max(1, range[0]);
  const to = Math.min(lines.length, range[1]);
  for (let n = from; n <= to; n++) {
    const called = entryPoints.filter((entryPoint) => callsEntryPoint(lines[n - 1]!, bindings, entryPoint));
    if (called.length) hits.push({ line: n, entryPoints: called });
  }
  return hits;
}

export interface TaintVerdictContext {
  /** Path of the target app inside the SonarQube project, for example "target-app". */
  targetPath?: string;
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

  const sym = symbolsFor(f.id, f.aliases);
  if (!sym || sym.entryPoints.length === 0 || sym.package !== packageName) {
    return parseHandOff(
      OracleVerdict,
      {
        ...base,
        verdict: "unknown",
        evidenceRef,
        detail: `SonarQube reported ${taint.length} taint issue(s), but advisory ${f.id} has no curated entry points for ${packageName}`,
      },
      "oracle.sonar-taint",
    );
  }

  const targetDir = ctx.targetDir ?? process.cwd();
  for (const issue of taint) {
    if (!issue.file || !issue.lines) continue;
    const hits = linesCallingEntryPoints(targetDir, fileInTarget(issue.file, ctx.targetPath), issue.lines, packageName, sym.entryPoints);
    if (hits.length) {
      const called = [...new Set(hits.flatMap((h) => h.entryPoints))]
        .map((entryPoint) => (entryPoint === "default" ? `${packageName}()` : `${packageName}.${entryPoint}`))
        .join(", ");
      return parseHandOff(
        OracleVerdict,
        {
          ...base,
          verdict: "reachable",
          evidenceRef,
          detail: `SonarQube taint issue ${issue.id} (${issue.rule}) at ${issue.file}:${hits.map((h) => h.line).join(",")} calls ${called}`,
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
      detail: `SonarQube reported ${taint.length} taint issue(s), but none on a line that uses ${packageName} entry point(s) ${sym.entryPoints.join(", ")}`,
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
