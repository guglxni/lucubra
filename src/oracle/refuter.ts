/**
 * Refuter (PLAN T-033, deterministic part). It tries to break a not_affected
 * claim by finding any way the app could call a vulnerable entry point that the
 * call graph or the probe might miss: a named import of the entry point, a
 * property access on the package's import, a re-export, or dynamic access on
 * the import binding (which it cannot rule out, so it counts as a refutation).
 * Finding nothing means it failed to refute.
 *
 * When Tirion is signed in, src/crew/debate.ts adds a debate between two agents on top;
 * this one always runs and needs no account.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { OracleVerdict, parseHandOff, type Finding } from "../contracts.ts";
import { symbolsFor } from "../scout/symbols.ts";
import { byCodeUnit } from "../util/order.ts";

export interface RefuterHit { file: string; line: number; why: string }

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort(byCodeUnit)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) { if (!["test", "tests", "__tests__"].includes(name)) walk(p); }
      else if (/\.[cm]?[jt]sx?$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function isWhitespace(code: number): boolean {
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

/** The part before the first `\s+as\s+`, the same split the regex performed. */
function importedName(part: string): string {
  const text = part.trim();
  let at = text.indexOf("as");
  while (at !== -1) {
    const before = at - 1;
    const after = at + 2;
    if (before >= 0 && after < text.length && isWhitespace(text.charCodeAt(before)) && isWhitespace(text.charCodeAt(after))) {
      let start = before;
      while (start > 0 && isWhitespace(text.charCodeAt(start - 1))) start--;
      return text.slice(0, start);
    }
    at = text.indexOf("as", at + 1);
  }
  return text;
}

/** The part before the first `\s*:\s*`, the same split the regex performed. */
function requiredName(part: string): string {
  const text = part.trim();
  const colon = text.indexOf(":");
  if (colon === -1) return text;
  let end = colon;
  while (end > 0 && isWhitespace(text.charCodeAt(end - 1))) end--;
  return text.slice(0, end);
}

/** Look for ways the app's shipped source could reach the entry points. `scanDirs` are the shipped folders. */
export function refuteStatic(targetDir: string, scanDirs: readonly string[], pkg: string, entryPoints: readonly string[]): { hits: RefuterHit[]; scanned: string[] } {
  const hits: RefuterHit[] = [];
  const scanned: string[] = [];
  const pkgRe = esc(pkg);
  for (const dir of scanDirs) {
    for (const file of sourceFiles(join(targetDir, dir))) {
      const rel = relative(targetDir, file);
      scanned.push(rel);
      const text = readFileSync(file, "utf8");
      const lines = text.split("\n");
      // Bindings the package is imported or required as.
      const bindings = new Set<string>();
      for (const m of text.matchAll(new RegExp(`import\\s+(?:\\*\\s+as\\s+)?(\\w+)\\s*(?:,\\s*\\{[^{}]*\\})?\\s*from\\s*["']${pkgRe}(?:/[^"']*)?["']`, "g"))) bindings.add(m[1]!);
      for (const m of text.matchAll(new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*require\\(\\s*["']${pkgRe}["']\\s*\\)`, "g"))) bindings.add(m[1]!);
      const named = new Set<string>();
      for (const m of text.matchAll(new RegExp(`import\\s*(?:\\w+\\s*,\\s*)?\\{([^{}]*)\\}\\s*from\\s*["']${pkgRe}["']`, "g"))) {
        for (const part of m[1]!.split(",")) { const n = importedName(part); if (n) named.add(n); }
      }
      for (const m of text.matchAll(new RegExp(`(?:const|let|var)\\s*\\{([^{}]*)\\}\\s*=\\s*require\\(\\s*["']${pkgRe}["']\\s*\\)`, "g"))) {
        for (const part of m[1]!.split(",")) { const n = requiredName(part); if (n) named.add(n); }
      }
      const lineOf = (idx: number) => text.slice(0, idx).split("\n").length;
      for (const ep of entryPoints) {
        if (ep !== "default" && named.has(ep)) hits.push({ file: rel, line: lineOf(text.indexOf(ep)), why: `imports ${ep} from ${pkg}` });
        if (new RegExp(`require\\(\\s*["']${pkgRe}/${esc(ep)}["']`).test(text)) hits.push({ file: rel, line: 1, why: `requires ${pkg}/${ep} directly` });
        if (new RegExp(`from\\s*["']${pkgRe}/${esc(ep)}["']`).test(text)) hits.push({ file: rel, line: 1, why: `imports ${pkg}/${ep} directly` });
      }
      if (new RegExp(`export\\s*\\*\\s*from\\s*["']${pkgRe}["']`).test(text)) hits.push({ file: rel, line: 1, why: `re-exports all of ${pkg}` });
      for (const b of bindings) {
        lines.forEach((ln, i) => {
          for (const ep of entryPoints) {
            if (ep === "default" ? new RegExp(`\\b${esc(b)}\\s*\\(`).test(ln) : new RegExp(`\\b${esc(b)}\\s*\\.\\s*${esc(ep)}\\b`).test(ln)) {
              hits.push({ file: rel, line: i + 1, why: ep === "default" ? `calls ${b}() from ${pkg}` : `uses ${b}.${ep}` });
            }
          }
          // A number is never a function name: `argv._[0]` is an argument list, not the library.
          if (new RegExp(`\\b${esc(b)}\\s*\\[(?!\\s*(?:["']\\w+["']|\\d+)\\s*\\])`).test(ln)) hits.push({ file: rel, line: i + 1, why: `dynamic property access on ${b}, which cannot be ruled out` });
          for (const ep of entryPoints) if (new RegExp(`\\b${esc(b)}\\s*\\[\\s*["']${esc(ep)}["']\\s*\\]`).test(ln)) hits.push({ file: rel, line: i + 1, why: `uses ${b}["${ep}"]` });
          if (new RegExp(`(?:Object\\.(?:values|entries|keys)|\\.\\.\\.)\\s*\\(?\\s*${esc(b)}\\b`).test(ln)) hits.push({ file: rel, line: i + 1, why: `iterates over ${b}, which cannot be ruled out` });
        });
      }
    }
  }
  return { hits, scanned };
}

export function refuterVerdict(f: Finding, targetDir: string, scanDirs: readonly string[], ctx: { baseSha: string; now: Date }): OracleVerdict {
  const sym = symbolsFor(f.id, f.aliases);
  const base = { oracle: "refuter" as const, kind: "static_analysis" as const, observedAt: ctx.now.toISOString(), baseSha: ctx.baseSha };
  if (!sym || !f.package || sym.package !== f.package.name) {
    return parseHandOff(OracleVerdict, { ...base, verdict: "unknown", evidenceRef: "refuter:no-entry-points", detail: "no curated entry points, nothing to refute" }, "oracle.refuter");
  }
  const { hits, scanned } = refuteStatic(targetDir, scanDirs, sym.package, sym.entryPoints);
  const evidence = createHash("sha256").update(JSON.stringify({ hits, scanned })).digest("hex");
  return parseHandOff(OracleVerdict, {
    ...base,
    verdict: hits.length ? "reachable" : "not_reachable",
    evidenceRef: `refuter:sha256:${evidence}`,
    detail: hits.length
      ? `refuted: ${hits.slice(0, 3).map((h) => `${h.file}:${h.line} ${h.why}`).join("; ")}`
      : `failed to refute: no import, property access, re-export or dynamic access of ${sym.entryPoints.join(", ")} in ${scanned.length} shipped files`,
  }, "oracle.refuter");
}
