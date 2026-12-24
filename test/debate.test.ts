import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { Finding } from "../src/contracts.ts";
import { debateClaim, type DebateClaimOptions, type DebateSpend } from "../src/crew/debate.ts";
import type { Exec } from "../src/util/exec.ts";

const REPO = new URL("..", import.meta.url).pathname;
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const NOW = () => new Date("2026-12-22T01:00:00Z");

interface FakeCall {
  member: string;
  round: number;
  prompt: string;
}

interface FakeReply {
  text: string;
  code?: number;
  usd?: number | null;
  sessionId?: string;
}

function answer(position: "holds" | "broken", over: Partial<{ reason: string; evidence: string[]; withdrawn_because: string | null; other_findings: string[] }> = {}): string {
  const body = {
    position,
    reason: over.reason ?? `${position} reason`,
    evidence: over.evidence ?? ["target-app/src/routes.ts:7 calls the listed function"],
    withdrawn_because: over.withdrawn_because ?? null,
    other_findings: over.other_findings ?? [],
  };
  return `${JSON.stringify(body)}\nFinal answer: ${position === "holds" ? "HOLDS" : "BROKEN"}`;
}

function fakeExec(
  reply: (call: FakeCall, index: number) => FakeReply | Promise<FakeReply>,
  calls: FakeCall[] = [],
): Exec {
  return async (_cmd, args) => {
    const promptArg = args[args.indexOf("-p") + 1]!;
    const promptFile = promptArg.startsWith("@") ? promptArg.slice(1) : promptArg;
    const match = /-(defender|challenger)-r(\d+)\.md$/.exec(basename(promptFile));
    if (!match) throw new Error(`unexpected prompt name ${promptFile}`);
    const call = { member: match[1]!, round: Number(match[2]), prompt: readFileSync(promptFile, "utf8") };
    const index = calls.length;
    calls.push(call);
    const out = await reply(call, index);
    const last = args[args.indexOf("--output-last-message") + 1]!;
    writeFileSync(last, out.text);
    const code = out.code ?? 0;
    return {
      code,
      stdout: `${JSON.stringify({
        schema_version: 1,
        outcome: { status: code === 0 ? "succeeded" : "failed" },
        exit_code: code,
        session_id: out.sessionId ?? `s-${call.member}-${call.round}`,
        usage: out.usd === null ? {} : { usd: out.usd ?? 0.01 },
      })}\n`,
      stderr: code === 0 ? "" : "fake tirion failed",
    };
  };
}

function spendRecorder(mayRun: () => boolean = () => true) {
  const records: { step: string; usd: number | null }[] = [];
  let asks = 0;
  const spend: DebateSpend = {
    mayRun: () => { asks += 1; return mayRun(); },
    record: (step, usd) => { records.push({ step, usd }); },
  };
  return { spend, records, asks: () => asks };
}

function fixture(over: Partial<DebateClaimOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "lc-debate-"));
  const finding = Finding.parse({
    source: "osv",
    id: "GHSA-29mw-wpgm-hmr9",
    aliases: ["CVE-2020-28500"],
    severity: "7.5",
    package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
    vulnerableSymbols: ["trim", "trimEnd"],
  });
  const { spend, records, asks } = spendRecorder();
  const options: DebateClaimOptions = {
    finding,
    claim: {
      status: "not_affected",
      justification: "vulnerable_code_not_in_execute_path",
      impactStatement: "No shipped path reaches the vulnerable function.",
      evidenceIds: ["jelly:1", "probe:1"],
    },
    repo: "target-app",
    baseSha: SHA,
    targetDir: root,
    promptsDir: join(REPO, "prompts"),
    root,
    now: NOW,
    spend,
    ...over,
  };
  return { root, options, records, asks };
}

function transcriptOf(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("Omega two-member debate", () => {
  it("agrees in one round with two calls and upholds", async () => {
    const { options } = fixture();
    const out = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    expect(out.outcome).toBe("upheld");
    expect(out.calls).toBe(2);
    expect(out.rounds).toBe(1);
    expect(out.usd).toBeCloseTo(0.02);
    expect(out.verdict).toMatchObject({ oracle: "tirion_refuter", kind: "model_judge", verdict: "not_reachable" });
    expect(out.verdict.evidenceRef).toMatch(/^evidence\/debates\/.+#sha256:[a-f0-9]{64}$/);
  });

  it("runs both agents read only, with the shell denied", async () => {
    const { options } = fixture();
    const inner = fakeExec(() => ({ text: answer("holds") }));
    const seen: string[][] = [];
    await debateClaim({ ...options, exec: async (cmd, args, opts) => { seen.push(args); return inner(cmd, args, opts); } });
    expect(seen).toHaveLength(2);
    for (const args of seen) {
      const mode = args.indexOf("--mode");
      expect(args.slice(mode, mode + 4)).toEqual(["--mode", "ask", "--deny-tool", "shell"]);
      expect(args).toContain("fail-on-ask");
    }
  });

  it("is refuted when both debaters say broken", async () => {
    const { options } = fixture();
    const out = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("broken") })) });
    expect(out.outcome).toBe("refuted");
    expect(out.verdict.verdict).toBe("reachable");
    expect(out.calls).toBe(2);
    expect(out.rounds).toBe(1);
  });

  it("accepts a challenger withdrawal with a reason", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => ({
      text: member === "challenger" && round === 1
        ? answer("broken", { reason: "round one counterexample" })
        : member === "challenger"
          ? answer("holds", { withdrawn_because: "the file:line is in a test, not shipped code" })
          : answer("holds"),
    }));
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("upheld");
    expect(out.rounds).toBe(2);
    expect(out.calls).toBe(4);
  });

  it("keeps a withdrawal without a reason contested", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => ({
      text: member === "challenger" && round === 1
        ? answer("broken")
        : member === "challenger"
          ? answer("holds", { withdrawn_because: null })
          : answer("holds"),
    }));
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("contested");
    expect(out.verdict.verdict).toBe("unknown");
  });

  it("keeps the Omega dissent for a split decision", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member }) => ({ text: answer(member === "defender" ? "holds" : "broken") }));
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("contested");
    const transcript = transcriptOf(join(options.root!, out.transcriptPath));
    expect(transcript["outcome"]).toBe("contested");
    expect(transcript["dissent"]).not.toBeNull();
    expect(transcript["rounds"]).toHaveLength(2);
  });

  it("uses a good last answer after an earlier failure", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => {
      if (member === "challenger" && round === 1) return { text: "not JSON\nFinal answer: HOLDS" };
      return { text: answer("holds") };
    });
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("upheld");
    expect(out.rounds).toBe(2);
    expect(out.calls).toBe(4);
  });

  it("treats a failed defender and a holding challenger as upheld", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => {
      if (round === 1) return { text: answer(member === "defender" ? "holds" : "broken") };
      if (member === "defender") return { text: "not JSON\nFinal answer: HOLDS" };
      return { text: answer("holds", { withdrawn_because: "the path is about another advisory" }) };
    });
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("upheld");
    expect(out.verdict.verdict).toBe("not_reachable");
    expect(out.verdict.detail).toMatch(/defender did not answer/);
  });

  it("treats a failed defender and a breaking challenger as refuted", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => {
      if (round === 1) return { text: answer(member === "defender" ? "holds" : "broken") };
      if (member === "defender") return { text: "not JSON\nFinal answer: HOLDS" };
      return { text: answer("broken") };
    });
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("refuted");
    expect(out.verdict.verdict).toBe("reachable");
    expect(out.verdict.detail).toMatch(/defender did not answer/);
  });

  it("goes to a person when the challenger says broken and then fails", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => {
      if (member === "challenger" && round === 2) return { text: "not JSON\nFinal answer: HOLDS" };
      return { text: answer(member === "defender" ? "holds" : "broken") };
    });
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("contested");
    expect(out.verdict.verdict).toBe("unknown");
  });

  it("fails a contradicting last line", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => ({
      text: member === "challenger" && round === 2
        ? `${JSON.stringify({ position: "holds", reason: "x", evidence: [], withdrawn_because: null, other_findings: [] })}\nFinal answer: BROKEN`
        : answer(member === "defender" ? "holds" : "broken"),
    }));
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("contested");
  });

  it("is incomplete when the challenger never answers and nobody raised a doubt", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member }) => ({ text: member === "challenger" ? "not JSON" : answer("holds") }));
    const out = await debateClaim({ ...options, exec });
    expect(out.outcome).toBe("incomplete");
    expect(out.verdict.verdict).toBe("unknown");
    expect(out.challenger).toBeNull();
  });

  it("goes to a person when only the defender answered and it says broken", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member }) => ({ text: member === "challenger" ? "not JSON" : answer("broken") }));
    expect((await debateClaim({ ...options, exec })).outcome).toBe("contested");
  });

  it("goes to a person when the defender says broken and then goes silent", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => ({ text: member === "challenger" ? answer("holds") : round === 1 ? answer("broken") : "not JSON" }));
    expect((await debateClaim({ ...options, exec })).outcome).toBe("contested");
  });

  it("reports what each side said first and last, without local paths", async () => {
    const { options } = fixture();
    const exec = fakeExec(({ member, round }) => ({
      text: member === "defender" ? answer("holds") : round === 1 ? answer("broken") : answer("holds", { withdrawn_because: `not reached in ${options.root}/src` }),
    }));
    const out = await debateClaim({ ...options, exec });
    expect(out.challenger).toMatchObject({ first: "broken", last: "holds", withdrawnBecause: "not reached in <repo>/src" });
    expect(out.defender).toMatchObject({ first: "holds", last: "holds" });
  });

  it("refuses a call when the budget says no and records no spend", async () => {
    const budget = spendRecorder(() => false);
    const { options } = fixture({ spend: budget.spend });
    const out = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    expect(out.outcome).toBe("incomplete");
    expect(out.calls).toBe(0);
    expect(budget.records).toEqual([]);
    expect(budget.asks()).toBeGreaterThan(0);
  });

  it("reuses saved answers after a restart and pays nothing", async () => {
    const { options, records } = fixture();
    const first = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    expect(first.calls).toBe(2);
    expect(records).toHaveLength(2);
    const cacheDir = join(options.root!, ".omega", "debates");
    expect(existsSync(cacheDir)).toBe(true);
    const cacheFiles = readdirSync(join(cacheDir, readdirSync(cacheDir)[0]!)).filter((name) => name.endsWith(".json"));
    expect(cacheFiles.length).toBeGreaterThan(0);
    const second = await debateClaim({
      ...options,
      exec: async () => { throw new Error("a restarted debate must not call Tirion"); },
    });
    expect(second.outcome).toBe("upheld");
    expect(second.calls).toBe(0);
    expect(second.usd).toBe(0);
    // The published file is the same one, and it still shows what the answers cost.
    expect(second.transcriptPath).toBe(first.transcriptPath);
    expect(transcriptOf(join(options.root!, second.transcriptPath))).toMatchObject({ calls: 2, usd: 0.02 });
    expect(records).toHaveLength(2);
  });

  it("does not reuse an answer when the prompt changed", async () => {
    const { options } = fixture();
    await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    const second = await debateClaim({
      ...options,
      lessons: ["a new lesson changes the prompt"],
      exec: fakeExec(() => ({ text: answer("holds") })),
    });
    expect(second.calls).toBe(2);
  });

  it("redacts the root and home folders in the published transcript", async () => {
    const { options } = fixture();
    const claim = {
      status: "not_affected",
      justification: "vulnerable_code_not_in_execute_path",
      impactStatement: `checked ${options.root}/target and ${homedir()}/secret`,
      evidenceIds: [],
    };
    const out = await debateClaim({ ...options, claim, exec: fakeExec(() => ({ text: answer("holds") })) });
    const text = readFileSync(join(options.root!, out.transcriptPath), "utf8");
    expect(text).not.toContain(options.root!);
    expect(text).not.toContain(homedir());
    expect(text).toContain("<repo>");
    expect(text).toContain("~");
  });

  it("keeps a hostile advisory id inside the transcript folder", async () => {
    const { options } = fixture({
      finding: Finding.parse({
        source: "osv",
        id: "../../evil",
        severity: "high",
        package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
      }),
    });
    const out = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    expect(dirname(out.transcriptPath)).toBe("evidence/debates");
    expect(basename(out.transcriptPath)).not.toContain("/");
    expect(out.verdict.evidenceRef.startsWith("evidence/debates/")).toBe(true);
  });

  it("writes the transcript hash in the verdict", async () => {
    const { options } = fixture();
    const out = await debateClaim({ ...options, exec: fakeExec(() => ({ text: answer("holds") })) });
    const hash = out.verdict.evidenceRef.split("#sha256:")[1]!;
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(readFileSync(join(options.root!, out.transcriptPath))).digest("hex")).toBe(hash);
  });
});
