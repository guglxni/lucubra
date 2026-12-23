/**
 * Probe oracle for a whole server (T-044). The route probe needs a module that
 * exports its handlers, which outside projects rarely have. This one starts the
 * project's own server with a small hook loaded first. The hook replaces the
 * vulnerable entry points of one package with recorders, then the probe sends
 * real HTTP requests and reads what was recorded.
 *
 * "Not reached" counts only when the hook saw the package load, a control call
 * proved every recorder works, and every configured path answered 2xx.
 *
 * The server is someone else's code, so it gets a bare environment: no tokens
 * and a home folder inside the probe folder.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import type { Finding } from "../contracts.ts";
import { symbolsFor } from "../scout/symbols.ts";
import { byCodeUnit } from "../util/order.ts";
import { DEFAULT_PAYLOADS, sourceLiterals } from "./generate.ts";
import type { ProbeOutcome } from "./run.ts";

export interface HttpProbeConfig {
  /** Script and arguments for node. {port} becomes a free port; other arguments pass unchanged. */
  start: string[];
  /** Files the server needs, written into its working folder as JSON. */
  files?: Record<string, unknown>;
  /** Paths to drive. Each must answer 2xx at least once or the probe is an error. */
  paths: string[];
}

export interface HttpProbeTarget {
  dir: string;
  scanDirs: string[];
  http: HttpProbeConfig;
}

const MAX_REQUESTS = 3000;
const BODIES: unknown[] = [
  { title: "a" },
  { id: "x1", title: "<%= 7*7 %>" },
  { "constructor.prototype.polluted": 1 },
  { nested: { list: [1, "a"], text: "${7*7}" } },
  JSON.parse('{"__proto__":{"polluted":1}}'),
  { constructor: { prototype: { polluted: 1 } } },
];

/** The hook: plain CommonJS, loaded with --require before the server. */
export function hookSource(pkg: string, entryPoints: readonly string[], recordFile: string): string {
  return `"use strict";
const Module = require("node:module");
const { appendFileSync } = require("node:fs");
const PKG = ${JSON.stringify(pkg)};
const ENTRY = ${JSON.stringify(entryPoints)};
const FILE = ${JSON.stringify(recordFile)};
const note = (kind, name) => appendFileSync(FILE, JSON.stringify({ kind, name }) + "\\n");
const wrapped = new WeakMap();
const mine = new WeakSet();
let control = null;
function record(name, fn) {
  if (mine.has(fn)) return fn;
  if (wrapped.has(fn)) return wrapped.get(fn);
  const hit = () => { if (control) { control.add(name); return true; } note("hit", name); return false; };
  const proxy = new Proxy(fn, {
    apply(target, self, args) { return hit() ? undefined : Reflect.apply(target, self, args); },
    construct(target, args, nt) { return hit() ? {} : Reflect.construct(target, args, nt); },
  });
  wrapped.set(fn, proxy);
  mine.add(proxy);
  return proxy;
}
/** Call the recorder the way the app would, without running the real function. */
function works(name, call) {
  control = new Set();
  try { call(); } catch {}
  const ok = control.has(name);
  control = null;
  return ok;
}
const done = new WeakSet();
function instrument(lib) {
  if (lib === null || (typeof lib !== "object" && typeof lib !== "function") || done.has(lib)) return lib;
  done.add(lib);
  for (const name of ENTRY) {
    if (name === "default") continue;
    let ok = false;
    for (const holder of [lib, lib.prototype]) {
      if (typeof holder?.[name] !== "function") continue;
      try { holder[name] = record(name, holder[name]); } catch {}
      ok = works(name, () => holder[name]());
      if (!ok) break;
    }
    note(ok ? "ready" : "blind", name);
  }
  if (typeof lib.runInContext === "function") {
    const make = lib.runInContext;
    lib.runInContext = function (...args) { return instrument(make.apply(this, args)); };
  }
  return lib;
}
const load = Module._load;
Module._load = function (request, ...rest) {
  const out = load.call(this, request, ...rest);
  if (request === PKG) {
    instrument(out);
    if (!ENTRY.includes("default") || typeof out !== "function") return out;
    const proxy = record("default", out);
    note(works("default", () => proxy()) ? "ready" : "blind", "default");
    return proxy;
  }
  const name = request.startsWith(PKG + "/") ? request.slice(PKG.length + 1).replace(/\\.js$/, "") : null;
  return name && ENTRY.includes(name) && typeof out === "function" ? record(name, out) : out;
};
`;
}

/** Names the app reads from a query object, such as \`req.query._sort\`. */
export function queryKeys(dirs: readonly string[]): string[] {
  const out = new Set<string>();
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path).sort(byCodeUnit)) if (name !== "node_modules" && !name.startsWith(".")) walk(join(path, name));
    } else if (/\.[cm]?[jt]s$/.test(path)) {
      for (const m of readFileSync(path, "utf8").matchAll(/\bquery\.(\w{1,40})/g)) out.add(m[1]!);
    }
  };
  for (const dir of dirs) walk(dir);
  return [...out];
}

interface Request { method: string; path: string; body?: unknown }

export function requestPlan(paths: readonly string[], keys: readonly string[], values: readonly string[]): Request[] {
  const out: Request[] = paths.map((path) => ({ method: "GET", path }));
  for (const path of paths) {
    for (const value of values) {
      const v = encodeURIComponent(value);
      for (const key of keys) out.push({ method: "GET", path: `${path}?${encodeURIComponent(key)}=${v}` });
      out.push({ method: "GET", path: `${path}?${keys.map((k) => `${encodeURIComponent(k)}=${v}`).join("&")}` });
      out.push({ method: "GET", path: `${path}?${v}=1` }, { method: "GET", path: `${path.replace(/\/$/, "")}/${v}` });
    }
  }
  const writes = ["POST", "PUT", "PATCH"].flatMap((method) => paths.flatMap((path) => BODIES.map((body) => ({ method, path, body }))));
  const last = paths.map((path) => ({ method: "DELETE", path }));
  return [...out.slice(0, MAX_REQUESTS - writes.length - last.length), ...writes, ...last];
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  await new Promise((closed) => server.close(closed));
  return port;
}

async function answers(url: string, child: ChildProcess, deadline: number): Promise<boolean> {
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    try { await (await fetch(url, { signal: AbortSignal.timeout(2000) })).arrayBuffer(); return true; } catch { await new Promise((next) => setTimeout(next, 100)); }
  }
  return false;
}

interface Drive { sent: number; statuses: Record<string, number>; silent: string[] }

async function drive(base: string, plan: readonly Request[], paths: readonly string[], deadline: number): Promise<Drive> {
  const statuses: Record<string, number> = {};
  const ok = new Set<string>();
  let sent = 0;
  for (const { method, path, body } of plan) {
    if (Date.now() > deadline) break;
    let status = "no answer";
    try {
      const r = await fetch(base + path, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      await r.arrayBuffer();
      status = String(r.status);
      if (r.ok && paths.includes(path)) ok.add(path);
    } catch { /* recorded as no answer */ }
    sent++;
    statuses[status] = (statuses[status] ?? 0) + 1;
  }
  return { sent, statuses, silent: paths.filter((p) => !ok.has(p)) };
}

interface PackageRun { error?: string; drive: Drive; planned: number; hits: Set<string>; ready: Set<string>; blind: Set<string> }

async function runPackage(target: HttpProbeTarget, dir: string, pkg: string, entryPoints: string[], deadline: number): Promise<PackageRun> {
  const recordFile = join(dir, "record.jsonl");
  const hook = join(dir, "hook.cjs");
  writeFileSync(recordFile, "");
  writeFileSync(hook, hookSource(pkg, entryPoints, recordFile));
  for (const [name, content] of Object.entries(target.http.files ?? {})) {
    const file = resolve(dir, name);
    if (dirname(file) !== dir) throw new Error(`http probe file ${name} must be a plain file name`);
    writeFileSync(file, JSON.stringify(content));
  }
  const port = await freePort();
  const [script, ...args] = target.http.start.map((a) => a.replaceAll("{port}", String(port)));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--require", hook, join(target.dir, script!), ...args], {
    cwd: dir,
    env: { PATH: process.env["PATH"] ?? "", HOME: dir, NODE_ENV: "test" },
    stdio: "ignore",
  });
  const exited = new Promise<void>((done) => { child.once("exit", () => done()); child.once("error", () => done()); });
  const scan = target.scanDirs.map((d) => join(target.dir, d));
  const values = [...new Set([...scan.flatMap((d) => sourceLiterals(d, 40)), ...DEFAULT_PAYLOADS])];
  const plan = requestPlan(target.http.paths, queryKeys(scan), values);
  let result: Drive = { sent: 0, statuses: {}, silent: [...target.http.paths] };
  let error: string | undefined;
  try {
    if (!(await answers(base + target.http.paths[0]!, child, Math.min(deadline, Date.now() + 20_000)))) error = "the server did not start";
    else {
      result = await drive(base, plan, target.http.paths, deadline);
      if (result.sent < plan.length) error = `out of time after ${result.sent} of ${plan.length} requests`;
      else if (child.exitCode !== null || child.signalCode !== null) error = "the server stopped during the probe";
    }
  } finally {
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(force);
  }
  const named = (kind: string) => new Set(readFileSync(recordFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; name: string }).filter((r) => r.kind === kind).map((r) => r.name));
  return { ...(error ? { error } : {}), drive: result, planned: plan.length, hits: named("hit"), ready: named("ready"), blind: named("blind") };
}

function outcomeOf(id: string, entryPoints: readonly string[], run: PackageRun, dir: string): ProbeOutcome {
  const hits = entryPoints.filter((e) => run.hits.has(e));
  const blind = entryPoints.filter((e) => !run.ready.has(e) || run.blind.has(e));
  const { sent, statuses, silent } = run.drive;
  const text = JSON.stringify({ advisory: id, hits, calls: sent, planned: run.planned, statuses, silent, instrumented: entryPoints.filter((e) => !blind.includes(e)), blind, ...(run.error ? { error: run.error } : {}) }, null, 2);
  const resultFile = join(dir, `${id}.result.json`);
  writeFileSync(resultFile, text);
  const base = { advisoryId: id, hits, calls: sent, resultFile, resultSha256: createHash("sha256").update(text).digest("hex") };
  if (hits.length) return { ...base, status: "reached", detail: `reached ${hits.join(", ")} within ${sent} web requests to the running server` };
  if (run.error) return { ...base, status: "error", detail: `probe did not finish: ${run.error}` };
  if (blind.length) return { ...base, status: "error", detail: `probe was blind to entry point(s): ${blind.join(", ")}` };
  if (silent.length) return { ...base, status: "error", detail: `no successful answer from ${silent.join(", ")}` };
  return { ...base, status: "not_reached", detail: `not reached in ${sent} web requests to the running server` };
}

export async function runHttpProbes(given: HttpProbeTarget, findings: readonly Finding[], opts: { timeoutMs?: number } = {}): Promise<Map<string, ProbeOutcome>> {
  const target = { ...given, dir: realpathSync(given.dir) };
  if (!target.http.paths.length || !target.http.start[0] || !existsSync(join(target.dir, target.http.start[0]))) throw new Error("http probe needs a start script inside the target and at least one path");
  const root = join(target.dir, ".lucubra", "http");
  rmSync(root, { recursive: true, force: true });
  const out = new Map<string, ProbeOutcome>();
  const packages = new Map<string, Map<string, string[]>>();
  for (const f of findings) {
    const sym = symbolsFor(f.id, f.aliases);
    if (!sym || !f.package || sym.package !== f.package.name) { if (!packages.get(sym?.package ?? "")?.has(f.id)) out.set(f.id, { advisoryId: f.id, status: "skipped", hits: [], calls: 0, detail: "no curated entry points for this advisory" }); continue; }
    packages.set(sym.package, (packages.get(sym.package) ?? new Map()).set(f.id, sym.entryPoints));
  }
  for (const [pkg, ids] of packages) {
    const dir = join(root, pkg.replace(/[^\w.-]/g, "_"));
    mkdirSync(dir, { recursive: true });
    const run = await runPackage(target, dir, pkg, [...new Set([...ids.values()].flat())], Date.now() + (opts.timeoutMs ?? 5 * 60_000));
    for (const [id, entryPoints] of ids) out.set(id, outcomeOf(id, entryPoints, run, dir));
  }
  return out;
}
