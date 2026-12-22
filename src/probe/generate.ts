/**
 * Probe oracle, execution side (PLAN T-014). Writes a Vitest file that wraps
 * the vulnerable entry points of one package, then drives every route of the
 * target app with generated queries. The test fails when any wrapped entry
 * point is called, so "fails" means reachable. It writes a result file with
 * what it called and what it hit, which is the evidence.
 *
 * Inputs: each handler is first called with a recording query to learn which
 * keys it reads; then keys get values from the string literals in the app's
 * own source plus a fixed payload list, until no new keys appear or the
 * per-handler cap is reached.
 *
 * The generated test checks that every entry point was actually wrapped before
 * it trusts a "not reached" result, and records the instrumented and blind
 * entry points in the result file.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { byCodeUnit } from "../util/order.ts";

export const DEFAULT_PAYLOADS = ["", "*", "1.0.0", "^1.0.0", ">=1.0.0 <2.0.0", "a".repeat(64), "__proto__", "<%= 7*7 %>", "${7*7}", "../../etc/passwd"];

/** Last `from "<specifier>"` in [start, limit), the match the old greedy regex chose. */
function lastFromSpecifier(text: string, start: number, limit: number): { end: number } | null {
  if (limit <= start) return null;
  let from = text.lastIndexOf("from", limit - 1);
  while (from >= start) {
    let j = from + 4;
    while (j < text.length && /\s/.test(text[j]!)) j++;
    if (j < text.length && (text[j] === '"' || text[j] === "'")) {
      let k = j + 1;
      while (k < text.length && text[k] !== '"' && text[k] !== "'") k++;
      if (k < text.length && k > j + 1) return { end: k + 1 };
    }
    if (from === 0) break;
    from = text.lastIndexOf("from", from - 1);
  }
  return null;
}

/**
 * Drop `import ... from "..."` and `export ... from "..."` statements.
 * Line anchored like the regex it replaces, but it scans the file once.
 */
function stripImportExportFrom(text: string): string {
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < text.length) {
    let p = i;
    while (p < text.length && /\s/.test(text[p]!)) p++;
    const keyword = text.startsWith("import", p) ? "import" : text.startsWith("export", p) ? "export" : null;
    const after = keyword ? p + keyword.length : p;
    if (!keyword || (after < text.length && /[A-Za-z0-9_]/.test(text[after]!))) {
      const next = text.indexOf("\n", p);
      if (next === -1) break;
      i = next + 1;
      continue;
    }
    const semi = text.indexOf(";", after);
    const limit = semi === -1 ? text.length : semi;
    const candidate = lastFromSpecifier(text, after, limit);
    if (!candidate) {
      // No later line before that semicolon has a candidate either.
      if (semi === -1) break;
      const next = text.indexOf("\n", semi + 1);
      if (next === -1) break;
      i = next + 1;
      continue;
    }
    out += text.slice(copied, i);
    let end = candidate.end;
    if (text[end] === ";") end++;
    copied = end;
    i = end;
    if (i > 0 && text[i - 1] !== "\n") {
      const next = text.indexOf("\n", i);
      if (next === -1) break;
      i = next + 1;
    }
  }
  return out + text.slice(copied);
}

function requireCallEnd(text: string, start: number): number {
  let i = start + "require".length;
  if (text[i] !== "(") return -1;
  i++;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  const quote = text[i];
  if (quote !== '"' && quote !== "'") return -1;
  let k = i + 1;
  while (k < text.length && text[k] !== '"' && text[k] !== "'") k++;
  if (k >= text.length || k === i + 1) return -1;
  k++;
  while (k < text.length && /\s/.test(text[k]!)) k++;
  return text[k] === ")" ? k + 1 : -1;
}

/** Drop require("...") calls, the same match as the regex it replaces. */
function stripRequireCalls(text: string): string {
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf("require", i);
    if (at === -1) break;
    const end = requireCallEnd(text, at);
    if (end === -1) { i = at + "require".length; continue; }
    out += text.slice(copied, at);
    copied = end;
    i = end;
  }
  return out + text.slice(copied);
}

/** String literals from the app's source (not tests, not node_modules), for query values. */
export function sourceLiterals(dir: string, limit = 64): string[] {
  const out = new Set<string>();
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort(byCodeUnit)) {
      if (name === "node_modules" || name.startsWith(".") || name === "test" || name === "tests") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.[cm]?[jt]s$/.test(name) && !/\.(test|spec)\./.test(name)) {
        const code = stripRequireCalls(stripImportExportFrom(readFileSync(p, "utf8")));
        for (const m of code.matchAll(/(["'])((?:(?!\1)[^\\\n]){1,40})\1/g)) {
          const s = m[2]!;
          if (!/^[./@]/.test(s) && !s.includes(" ") && out.size < limit) out.add(s);
        }
      }
    }
  };
  walk(dir);
  return [...out];
}

export interface ProbeSpec {
  advisoryId: string;
  pkg: string;
  entryPoints: string[];
  /** Path of the routes module, relative to the probe file's folder. */
  routesImport: string;
  routesExport: string;
  values: string[];
  resultFile: string;
  maxCallsPerHandler?: number;
}

export function probeSource(spec: ProbeSpec): string {
  const s = JSON.stringify;
  const values = [
    ...spec.values,
    ...spec.entryPoints.filter((name) => name !== "default").map((name) => `<% _.${name}("a", "b") %>`),
  ];
  return `// Generated by Lucubra for ${spec.advisoryId}. Do not edit; it is rewritten each night.
import { writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";

const ENTRY = ${s(spec.entryPoints)};
const VALUES = ${s(values)};
const MAX_CALLS = ${spec.maxCallsPerHandler ?? 400};
const hits = [];
const wrappedFns = [];
const originalNamed = new Set();

vi.mock(${s(spec.pkg)}, async (importOriginal) => {
  const real = await importOriginal();
  const mod = real?.default ?? real;
  for (const name of Object.keys(real ?? {})) {
    if (name !== "default") originalNamed.add(name);
  }
  const wrap = (name, fn) => {
    const wrapped = new Proxy(fn, {
      apply(t, self, args) { hits.push(name); return Reflect.apply(t, self, args); },
      construct(t, args, nt) { hits.push(name); return Reflect.construct(t, args, nt); },
    });
    wrappedFns.push(wrapped);
    return wrapped;
  };
  const copyOf = (obj) => {
    if (typeof obj !== "function") return { ...obj };
    const copy = new Proxy(function () {}, {
      apply(_t, self, args) { return Reflect.apply(obj, self, args); },
      construct(_t, args) { return Reflect.construct(obj, args); },
    });
    return Object.assign(copy, obj);
  };
  let target = mod;
  let copied = false;
  const assign = (name, value) => {
    if (!copied) {
      try {
        mod[name] = value;
        if (mod[name] === value) return true;
      } catch { /* fall back to a copy */ }
      target = copyOf(mod);
      copied = true;
    }
    try {
      target[name] = value;
      return target[name] === value;
    } catch {
      return false;
    }
  };
  for (const name of ENTRY) {
    if (name === "default") continue;
    const fn = mod?.[name];
    if (typeof fn === "function") assign(name, wrap(name, fn));
  }
  const source = copied ? target : mod;
  const def = ENTRY.includes("default") && typeof source === "function" ? wrap("default", source) : source;
  return { ...source, default: def };
});

function recordingQuery(base, seen) {
  return new Proxy(base, { get(t, k) { if (typeof k === "string") seen.add(k); return t[k]; } });
}

test(${s(`no route reaches ${spec.pkg} ${spec.entryPoints.join(", ")}`)}, async () => {
  const mocked = await import(${s(spec.pkg)});
  const instrumented = [];
  const blind = [];
  const get = (obj, key) => { try { return obj?.[key]; } catch { return undefined; } };
  for (const name of ENTRY) {
    let ok;
    if (name === "default") {
      ok = wrappedFns.includes(get(mocked, "default"));
    } else {
      const defOk = wrappedFns.includes(get(get(mocked, "default"), name));
      const namedOk = !originalNamed.has(name) || (Object.prototype.hasOwnProperty.call(mocked, name) && wrappedFns.includes(get(mocked, name)));
      ok = defOk && namedOk;
    }
    if (ok) instrumented.push(name);
    else blind.push(name);
  }
  const mod = await import(${s(spec.routesImport)});
  const routes = mod[${s(spec.routesExport)}];
  const calls = [];
  for (const [name, handler] of Object.entries(routes)) {
    const keys = new Set();
    const tried = new Set();
    let queue = [{}];
    let count = 0;
    while (queue.length && count < MAX_CALLS) {
      const q = queue.shift();
      const sig = JSON.stringify(q);
      if (tried.has(sig)) continue;
      tried.add(sig);
      const seen = new Set();
      count++;
      try { await handler(recordingQuery({ ...q }, seen)); } catch { /* errors are fine; only reaching matters */ }
      calls.push({ route: name, query: q });
      for (const k of seen) {
        if (!keys.has(k)) {
          keys.add(k);
          const grown = [];
          for (const prev of [q, ...queue]) for (const v of VALUES) grown.push({ ...prev, [k]: v });
          queue = queue.concat(grown);
        }
      }
    }
  }
  writeFileSync(${s(spec.resultFile)}, JSON.stringify({ advisory: ${s(spec.advisoryId)}, hits: [...new Set(hits)], calls: calls.length, routes: Object.keys(routes), instrumented, blind }, null, 2));
  expect([...new Set(hits)]).toEqual([]);
});
`;
}

export function relImport(fromDir: string, file: string): string {
  const r = relative(fromDir, file).replace(/\\/g, "/");
  return r.startsWith(".") ? r : `./${r}`;
}
