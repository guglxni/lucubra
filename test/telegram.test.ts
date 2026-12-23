import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readHiddenLine, waitForPairing } from "../src/cli/telegram.ts";
import { answer, listen, type ListenClient } from "../src/deliver/bot.ts";
import { TelegramInlineKeyboardMarkup } from "../src/contracts.ts";
import {
  createTelegram,
  deliverReport,
  parseHttpsApp,
  isTelegramBotToken,
  readTelegramCredentials,
  reportKeyboard,
  reportMessages,
  writeTelegramCredentials,
  type SendMessageOptions,
  type TelegramClient,
} from "../src/deliver/telegram.ts";
import { DEFAULT_ELEVENLABS_MODEL, DEFAULT_ELEVENLABS_VOICE, isElevenLabsKey, speak, voiceScript, VOICE_MAX_CHARS } from "../src/deliver/voice.ts";
import type { UpgradeResult } from "../src/fixer/upgrade.ts";
import type { FindingRow, NightSummary } from "../src/night.ts";
import { readShift, type ShiftFacts } from "../src/report/shift.ts";
import { flippedShift, splitVote } from "./helpers/changed-night.ts";

function row(partial: Partial<FindingRow> & { id: string }): FindingRow {
  return {
    id: partial.id,
    aliases: partial.aliases ?? [],
    package: partial.package ?? "lodash",
    version: partial.version ?? "4.17.20",
    path: partial.path ?? "assess",
    decision: partial.decision ?? "not_affected",
    ...(partial.justification ? { justification: partial.justification } : {}),
    reason: partial.reason ?? "The app never calls lodash.template: jelly says no.",
    oracles: partial.oracles ?? [
      { oracle: "jelly", kind: "static_analysis", verdict: "not_reachable", detail: "no match", evidenceRef: "jelly:1" },
      { oracle: "probe", kind: "execution", verdict: "not_reachable", detail: "no call", evidenceRef: "probe:1" },
    ],
    leaf: partial.leaf === undefined ? 1 : partial.leaf,
    statementId: partial.statementId ?? `lc-stmt:${partial.id}:abcdef1`,
    rank: partial.rank ?? 1,
    reasons: partial.reasons ?? [],
    ...(partial.debate ? { debate: partial.debate } : {}),
  };
}

function fix(partial: Partial<UpgradeResult> & { findingId: string }): UpgradeResult {
  return {
    findingId: partial.findingId,
    branch: partial.branch ?? `lc/${partial.findingId}/abcdef1`,
    commit: partial.commit === undefined ? "abcdef1234567890" : partial.commit,
    passed: partial.passed ?? true,
    stoppedAt: partial.stoppedAt === undefined ? null : partial.stoppedAt,
    ladder: partial.ladder ?? [{ rung: "gate", pass: true, detail: "quality gate passed" }],
    pullRequest: partial.pullRequest === undefined ? null : partial.pullRequest,
    detail: partial.detail ?? "ladder passed; installed semver@7.5.2",
    author: partial.author ?? "npm",
    tirionSession: partial.tirionSession === undefined ? null : partial.tirionSession,
    tirionRuns: partial.tirionRuns ?? 0,
  };
}

function summary(over: Partial<NightSummary> = {}): NightSummary {
  return {
    date: "2026-12-22",
    baseSha: "abcdef1234567890",
    generatedAt: "2026-12-23T05:00:00.000Z",
    findings: [],
    skipped: [],
    treeHead: { size: 7, rootHash: "b".repeat(64), timestamp: "2026-12-23T05:00:00.000Z" },
    verify: { ok: true, failures: [], warnings: [] },
    vexFile: "vex/lucubra.openvex.json",
    vexctl: { ran: true, ok: true, detail: "merged 7 statements" },
    grype: { ran: true, ok: true, detail: "no matches", matches: [], suppressed: [] },
    budget: { capUsd: 2, spentUsd: 0.12 },
    tirion: "2 claims checked",
    fixes: [],
    sonarTaint: { ran: true, detail: "queried SonarQube", verdicts: [] },
    sonarGate: { ran: true, status: "OK", detail: "quality gate passed", openIssues: {} },
    beliefs: { path: ".omega/beliefs.json", ok: true, detail: "rebuilt from the log" },
    ...over,
  };
}

const line = (ts: string, event: string, data: Record<string, unknown> = {}) => JSON.stringify({ ts, event, ...data });
const step = (id: string, status = "succeeded", replayed = false) => ({ step: id, status, replayed });

const cleanLog = [
  line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
  line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
  line("2026-12-22T19:30:02.000Z", "cycle.end", { cycle: 0, assess: "succeeded", replayed: false }),
  line("2026-12-23T03:30:00.000Z", "night.end", { cycles: 1 }),
].join("\n") + "\n";
const cleanShift = readShift(cleanLog);

function failedShift(stepId = "scout"): ShiftFacts {
  return readShift([
    line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
    line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
    line("2026-12-22T19:30:02.000Z", "epoch", {
      task: "lucubra-plan",
      status: "failed",
      steps: [{ step: stepId, status: "failed", replayed: false, error: "<boom>&" }],
    }),
    line("2026-12-22T19:30:03.000Z", "cycle.end", { cycle: 0, assess: "failed", replayed: false }),
    line("2026-12-23T03:30:00.000Z", "night.end", { cycles: 1 }),
  ].join("\n"));
}

function writeNight(root: string, s: NightSummary, log = cleanLog): void {
  mkdirSync(join(root, "runs"), { recursive: true });
  writeFileSync(join(root, "runs", `${s.date}.summary.json`), `${JSON.stringify(s, null, 2)}\n`);
  writeFileSync(join(root, "runs", `${s.date}.jsonl`), log);
}

function fakeClient() {
  const sent: { chatId: unknown; text: string }[] = [];
  const edits: { messageId: number; text: string }[] = [];
  const voices: { message_id: number }[] = [];
  const client = {
    sendMessage: vi.fn(async (chatId: number | string, text: string) => {
      sent.push({ chatId, text });
      return { message_id: 101, chat: { id: Number(chatId), type: "private" } };
    }),
    editMessageText: vi.fn(async (_chatId: number | string, messageId: number, text: string) => {
      edits.push({ messageId, text });
      return { message_id: messageId, chat: { id: 1, type: "private" } };
    }),
    sendVoice: vi.fn(async () => {
      const voice = { message_id: 202 };
      voices.push(voice);
      return voice;
    }),
  };
  return { client: client as unknown as TelegramClient, sent, edits, voices };
}

const verifyOk = () => ({ ok: true, leaves: 7, treeHeads: 1, failures: [], warnings: [] });
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("telegram client and credentials", () => {
  it("never includes the token or request URL in an error", async () => {
    const token = "123456:SECRETSECRETSECRETSECRETSECRET";
    const client = createTelegram({
      token,
      fetch: async () => jsonResponse({ ok: false, description: `bad token ${token}` }, 400),
    });
    let message = "";
    try {
      await client.sendMessage(1, "hello");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("sendMessage");
    expect(message).toContain("HTTP 400");
    expect(message).not.toContain(token);
    expect(message).not.toContain("api.telegram.org");

    const network = createTelegram({
      token,
      fetch: async () => {
        throw new Error(`request to https://api.telegram.org/bot${token}/getMe failed`);
      },
    });
    await expect(network.getMe()).rejects.toThrow("telegram getMe: request failed");
    await expect(network.getMe()).rejects.not.toThrow(token);
  });

  it("retries a 429 once after retry_after through the injected sleep", async () => {
    let calls = 0;
    const sleep = vi.fn(async (_ms: number) => {});
    const client = createTelegram({
      token: "123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      sleep,
      fetch: async () => {
        calls++;
        if (calls === 1) return jsonResponse({ ok: false, description: "Too Many Requests", parameters: { retry_after: 2 } }, 429);
        return jsonResponse({ ok: true, result: { message_id: 1 } });
      },
    });
    const sent = await client.sendMessage(1, "hello");
    expect(sent.message_id).toBe(1);
    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("checks the bot token shape before any request", () => {
    expect(isTelegramBotToken("123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBe(true);
    expect(isTelegramBotToken("123456:short")).toBe(false);
    expect(isTelegramBotToken("abc:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBe(false);
    expect(() => createTelegram({ token: "123456:short" })).toThrow("that does not look like a bot token");
  });

  it("accepts only HTTPS morning edition app URLs", () => {
    expect(parseHttpsApp(undefined)).toBeUndefined();
    expect(parseHttpsApp("https://example.com/morning")).toBe("https://example.com/morning");
    for (const value of ["http://example.com/morning", "ftp://example.com/file", "not a url", ""]) {
      expect(() => parseHttpsApp(value)).toThrow("--app must be an https URL");
    }
  });

  it("treats message is not modified as unchanged", async () => {
    const client = createTelegram({
      token: "123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      fetch: async () => jsonResponse({ ok: false, description: "Bad Request: message is not modified" }, 400),
    });
    await expect(client.editMessageText(1, 2, "same")).resolves.toBe(true);
  });

  it("writes credentials as 0600 and refuses group-readable files", () => {
    const file = join(mkdtempSync(join(tmpdir(), "lc-tg-creds-")), "telegram.json");
    writeTelegramCredentials({ token: "token", chatId: 42 }, file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readTelegramCredentials(file)).toEqual({ token: "token", chatId: 42 });
    if (process.platform !== "win32") {
      chmodSync(file, 0o640);
      expect(() => readTelegramCredentials(file)).toThrow(/group or others/);
      chmodSync(file, 0o620);
      expect(() => readTelegramCredentials(file)).toThrow(/group or others/);
      chmodSync(file, 0o604);
      expect(() => readTelegramCredentials(file)).toThrow(/group or others/);
    }
  });
});

describe("telegram report", () => {
  it("escapes ampersands and angle brackets in summary values", () => {
    const s = summary({
      findings: [row({
        id: "GHSA-<x>&",
        aliases: ["CVE-<y>&"],
        package: "pkg&",
        reason: "<script>alert('x')</script>&",
      })],
    });
    const text = reportMessages(s, cleanShift, "2026-12-22")[0]!;
    expect(text).toContain("&lt;script&gt;");
    expect(text).toContain("&amp;");
    expect(text).not.toContain("<script>");
    expect(text).not.toContain("GHSA-<x>&");
  });

  it("stays under 4096 with 60 findings, keeps a failed step and balances tags", () => {
    const findings = Array.from({ length: 60 }, (_, i) => row({
      id: `GHSA-${i}-abcdef`,
      rank: i + 1,
      package: `pkg${i}`,
      reason: `reason ${i} ${"x".repeat(80)} <>&`,
    }));
    const text = reportMessages(summary({ findings }), failedShift("scout"), "2026-12-22")[0]!;
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("scout");
    expect(text).toMatch(/left out/);
    expect((text.match(/<b>/g) ?? []).length).toBe((text.match(/<\/b>/g) ?? []).length);
    expect((text.match(/<a /g) ?? []).length).toBe((text.match(/<\/a>/g) ?? []).length);
    expect(text).not.toContain("<boom>");
  });

  it("links pull requests and names the branch when there is no pull request", () => {
    const findings = [
      row({ id: "GHSA-a", decision: "affected", package: "semver", version: "7.5.1", reason: "Upgrade semver to 7.5.2." }),
      row({ id: "GHSA-b", decision: "affected", package: "minimist", version: "1.2.5", reason: "Upgrade minimist to 1.2.6." }),
    ];
    const fixes = [
      fix({ findingId: "GHSA-a", pullRequest: 42, detail: "installed semver@7.5.2" }),
      fix({ findingId: "GHSA-b", pullRequest: null, branch: "lc/GHSA-b/abcdef1", detail: "installed minimist@1.2.6" }),
    ];
    const options = { repoUrl: "https://github.com/acme/widget.git" };
    const text = reportMessages(summary({ findings, fixes }), cleanShift, "2026-12-22", options)[0]!;
    expect(text).toContain('href="https://github.com/acme/widget/pull/42"');
    expect(text).toContain("lc/GHSA-b/abcdef1");

    const keyboard = reportKeyboard(summary({ findings, fixes }), options);
    expect(keyboard.inline_keyboard.flat().some((button) => "url" in button && button.url === "https://github.com/acme/widget/pull/42")).toBe(true);
  });

  it("puts the morning edition web app button first and parses the keyboard contract", () => {
    const url = "https://example.com/morning";
    const keyboard = reportKeyboard(summary(), { appUrl: url });
    expect(keyboard.inline_keyboard[0]).toEqual([{ text: "Open the morning edition", web_app: { url } }]);
    expect(TelegramInlineKeyboardMarkup.parse(keyboard)).toEqual(keyboard);

    const messages = reportMessages(summary(), cleanShift, "2026-12-22", { appUrl: url });
    expect(messages.replyMarkup.inline_keyboard[0]).toEqual([{ text: "Open the morning edition", web_app: { url } }]);
  });

  it("shows the What changed button only when there is something to show", () => {
    const finding = row({
      id: "GHSA-one",
      decision: "affected",
      oracles: splitVote,
    });
    const s = summary({ findings: [finding] });
    const shift = flippedShift("GHSA-one", "bbbbbbb2222222");
    const labels = (keyboard: ReturnType<typeof reportKeyboard>) => keyboard.inline_keyboard.flat().map((button) => button.text);
    expect(labels(reportKeyboard(s, {}, shift))).toContain("What changed");
    expect(labels(reportKeyboard(s, {}, cleanShift))).toContain("What changed");
    expect(labels(reportKeyboard(summary(), {}, cleanShift))).not.toContain("What changed");
  });

  it("puts a failed night or log in the first line", () => {
    const failed = reportMessages(summary({ verify: { ok: false, failures: ["bad"], warnings: [] } }), cleanShift, "2026-12-22")[0]!;
    expect(failed.split("\n")[0]).toContain("FAILS");
    const stepFailed = reportMessages(summary(), failedShift("scout"), "2026-12-22")[0]!;
    expect(stepFailed.split("\n")[0]).toContain("Night failed");
  });

  it("keeps refused upgrades, one failed cycle and a failed pull out of the lead", () => {
    const refused = summary({ fixes: [fix({ findingId: "GHSA-x", passed: false })] });
    const text = reportMessages(refused, cleanShift, "2026-12-22")[0]!;
    expect(text.split("\n")[0]).not.toContain("Night failed");
    expect(text).toContain("Refused upgrade for GHSA-x");

    const shift = readShift([
      line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:02.000Z", "cycle.end", { cycle: 0, assess: "failed", replayed: false }),
      line("2026-12-22T19:30:03.000Z", "cycle.start", { cycle: 1 }),
      line("2026-12-22T19:30:04.000Z", "cycle.end", { cycle: 1, assess: "succeeded", replayed: false }),
      line("2026-12-22T19:30:05.000Z", "pull.failed", { error: "git pull failed" }),
      line("2026-12-22T19:30:06.000Z", "night.end", { cycles: 2 }),
    ].join("\n"));
    const both = reportMessages(summary(), shift, "2026-12-22")[0]!;
    expect(both.split("\n")[0]).not.toContain("Night failed");
    expect(both).toContain("One cycle failed.");
    expect(both).toContain("Pull failed 1 time.");
  });

  it("formats phone sections with blank lines, bullets, code and no advisory list", () => {
    const s = summary({
      findings: [
        row({ id: "GHSA-code", decision: "affected" }),
        row({ id: "GHSA-sleep", decision: "not_affected", reason: "The app never calls lodash.template: no." }),
      ],
      fixes: [fix({ findingId: "GHSA-code", pullRequest: null })],
    });
    const text = reportMessages(s, cleanShift, "2026-12-22")[0]!;
    expect(text).toContain("\n\n<b>What went wrong</b>\n");
    expect(text).toContain("\n\n<b>What we let you sleep through</b>\n");
    expect(text).toContain("• Merge branch lc/GHSA-code/abcdef1");
    expect(text).toContain("<code>git diff main...lc/GHSA-code/abcdef1</code>");
    expect(text).not.toContain("`");
    expect(text).not.toContain("Advisories:");
    expect(text).not.toContain("GHSA-sleep");

    const needs = answer("/needs", s, cleanShift, verifyOk).join("\n");
    expect(needs).toContain("• ");
    expect(needs).toContain("<code>git diff main...lc/GHSA-code/abcdef1</code>");
    const slept = answer("/slept", s, cleanShift, verifyOk).join("\n");
    expect(slept).toContain("• ");
    expect(slept).not.toContain("Advisories:");
  });
});

describe("delivery", () => {
  it("sends once, does nothing for the same content, and edits changed content", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-tg-deliver-"));
    const s = summary({ findings: [row({ id: "GHSA-one", decision: "not_affected" })] });
    writeNight(root, s);
    const { client, sent, edits, voices } = fakeClient();
    const audio = vi.fn(async () => new Response(Uint8Array.from([9]).buffer, { status: 200 }));
    const deps = { client, chatId: 7, elevenLabsKey: "eleven", fetch: audio };

    const first = await deliverReport(root, s.date, deps);
    expect(first.status).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(voices).toHaveLength(1);
    const stateFile = join(root, "report", `${s.date}.telegram.json`);
    expect(existsSync(stateFile)).toBe(true);
    expect(JSON.parse(readFileSync(stateFile, "utf8"))).toMatchObject({ chatId: 7, messageId: 101, voiceMessageId: 202 });

    const same = await deliverReport(root, s.date, deps);
    expect(same.status).toBe("unchanged");
    expect(sent).toHaveLength(1);
    expect(edits).toHaveLength(0);

    const changed = summary({
      findings: [
        row({ id: "GHSA-one", decision: "not_affected" }),
        row({ id: "GHSA-two", decision: "affected" }),
      ],
    });
    writeNight(root, changed);
    const edited = await deliverReport(root, s.date, deps);
    expect(edited.status).toBe("edited");
    expect(sent).toHaveLength(1);
    expect(edits).toHaveLength(1);
    expect(voices).toHaveLength(1);
    expect(JSON.parse(readFileSync(stateFile, "utf8")).voiceMessageId).toBe(202);
  });

  it("puts the morning edition web app button first when an app URL is supplied", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-tg-app-"));
    const s = summary();
    writeNight(root, s);
    const seen: { options?: SendMessageOptions } = {};
    const client = {
      sendMessage: vi.fn(async (_chatId: number | string, _text: string, options?: SendMessageOptions) => {
        seen.options = options;
        return { message_id: 101 };
      }),
    };
    await deliverReport(root, s.date, {
      client: client as unknown as TelegramClient,
      chatId: 7,
      appUrl: "https://example.com/morning",
      voice: false,
    });
    expect(seen.options?.replyMarkup?.inline_keyboard[0]).toEqual([
      { text: "Open the morning edition", web_app: { url: "https://example.com/morning" } },
    ]);
  });

  it("sends no voice note when there is no ElevenLabs key", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-tg-novoice-"));
    const s = summary();
    writeNight(root, s);
    const { client, sent, voices } = fakeClient();
    const fetch = vi.fn(async () => new Response(Uint8Array.from([1]).buffer));
    await deliverReport(root, s.date, { client, chatId: 7, fetch });
    expect(sent).toHaveLength(1);
    expect(voices).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns a voice error after text delivery and retries only the voice note", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-tg-voicefail-"));
    const s = summary();
    writeNight(root, s);
    let failVoice = true;
    const client = {
      sendMessage: vi.fn(async () => ({ message_id: 101 })),
      editMessageText: vi.fn(async () => ({ message_id: 101 })),
      sendVoice: vi.fn(async () => {
        if (failVoice) throw new Error("voice failed with eleven-secret\nsecond line");
        return { message_id: 202 };
      }),
    };
    const audio = vi.fn(async () => new Response(Uint8Array.from([9]).buffer, { status: 200 }));
    const deps = {
      client: client as unknown as TelegramClient,
      chatId: 7,
      elevenLabsKey: "eleven-secret",
      fetch: audio,
    };

    const first = await deliverReport(root, s.date, deps);
    expect(first.status).toBe("sent");
    expect(first.voiceMessageId).toBeUndefined();
    expect(first.voiceError).toContain("voice failed with [redacted]");
    expect(first.voiceError).not.toContain("eleven-secret");
    expect(first.voiceError).not.toContain("second line");
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    const stateFile = join(root, "report", `${s.date}.telegram.json`);
    expect(JSON.parse(readFileSync(stateFile, "utf8")).voiceMessageId).toBeUndefined();

    failVoice = false;
    const second = await deliverReport(root, s.date, deps);
    expect(second.status).toBe("unchanged");
    expect(second.voiceMessageId).toBe(202);
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.editMessageText).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(stateFile, "utf8")).voiceMessageId).toBe(202);
  });

  it("counts a not modified edit as unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-tg-notmodified-"));
    const s = summary();
    writeNight(root, s);
    const client = {
      sendMessage: vi.fn(async () => ({ message_id: 101 })),
      editMessageText: vi.fn(async () => {
        throw new Error("telegram editMessageText: HTTP 400: Bad Request: message is not modified");
      }),
    };
    const deps = { client: client as unknown as TelegramClient, chatId: 7 };
    await deliverReport(root, s.date, deps);

    const changed = summary({ findings: [row({ id: "GHSA-new", decision: "affected" })] });
    writeNight(root, changed);
    const second = await deliverReport(root, s.date, deps);
    expect(second.status).toBe("unchanged");
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.editMessageText).toHaveBeenCalledTimes(1);
  });
});

describe("read-only bot", () => {
  const s = summary({
    findings: [row({
      id: "GHSA-one",
      aliases: ["CVE-2026-0001"],
      decision: "not_affected",
      reason: "The app never calls lodash.template.",
      oracles: [
        { oracle: "jelly", kind: "static_analysis", verdict: "not_reachable", detail: "no match", evidenceRef: "jelly:1" },
        { oracle: "probe", kind: "execution", verdict: "unknown", detail: "no route", evidenceRef: "probe:1" },
      ],
    })],
  });

  it("answers /why by advisory id or CVE alias with each check on one line", () => {
    for (const query of ["GHSA-one", "CVE-2026-0001"]) {
      const text = answer(`/why ${query}`, s, cleanShift, verifyOk).join("\n");
      expect(text).toContain("GHSA-one");
      expect(text).toContain("not_affected");
      expect(text).toContain("The app never calls lodash.template.");
      expect(text).toMatch(/jelly: not_reachable/);
      expect(text).toMatch(/probe: unknown/);
    }
  });

  it("shows the debate and transcript in /why", () => {
    const finding = row({
      id: "GHSA-debate",
      debate: {
        outcome: "contested",
        transcript: "debates/GHSA-debate.md",
        rounds: 2,
        challenger: { first: "broken", last: "holds", reason: "dynamic dispatch could reach it", withdrawnBecause: null },
        defender: { first: "holds", last: "holds", reason: "the probe covered every route", withdrawnBecause: null },
      },
    });
    const text = answer("/why GHSA-debate", summary({ findings: [finding] }), cleanShift, verifyOk).join("\n");
    expect(text).toContain("Debate: Challenger said the claim was broken: dynamic dispatch could reach it.");
    expect(text).toContain("Defender answered that the claim holds: the probe covered every route.");
    expect(text).toContain("Challenger changed their mind, from broken to holds; the claim is contested.");
    expect(text).toContain("Transcript: debates/GHSA-debate.md");
  });

  it("shows contested claims and merge approvals under Needs you without running them", () => {
    const finding = row({
      id: "GHSA-contested",
      decision: "under_investigation",
      debate: {
        outcome: "contested",
        transcript: "debates/GHSA-contested.md",
        rounds: 2,
        challenger: { first: "broken", last: "broken", reason: "a route reaches it", withdrawnBecause: null },
        defender: { first: "holds", last: "holds", reason: "the route is not shipped", withdrawnBecause: null },
      },
    });
    const s = summary({
      findings: [finding],
      mergeRequests: [{
        id: "lc-approval:GHSA-contested",
        pullRequest: 7,
        headSha: "abcdef1234567890",
        findingId: "GHSA-contested",
        package: "lodash",
        version: "4.17.20",
      }],
    });
    const text = answer("/needs", s, cleanShift, verifyOk).join("\n");
    expect(text).toContain("Settle GHSA-contested (lodash): the claim is contested.");
    expect(text).toContain("Transcript: <code>debates/GHSA-contested.md</code>.");
    expect(text).toContain("pull request #7, commit <code>abcdef1</code>.");
    expect(text).toContain("<code>node bin/lucubra.ts approvals approve lc-approval:GHSA-contested</code>");
  });

  it("adds fixed findings and lessons to the report", () => {
    const s = summary({
      fixed: [{ id: "GHSA-fixed", package: "semver", from: "7.5.1", to: "7.5.2", reason: "Upgraded semver." }],
      lessons: {
        learned: ["Read the lockfile before the call graph."],
        refreshed: 1,
        live: 2,
        expired: 0,
        dreamId: "dream-1",
        note: null,
      },
    });
    const text = answer("/report", s, cleanShift, verifyOk).join("\n");
    expect(text).toContain("<b>Fixed since the last answer</b>");
    expect(text).toContain("GHSA-fixed (semver): 7.5.1 -&gt; 7.5.2. Upgraded semver.");
    expect(text).toContain("<b>Learned tonight</b>");
    expect(text).toContain("Read the lockfile before the call graph.");
    expect(text).toContain("Two older lessons are still live.");
  });

  it("does not echo an unknown id, hostile text, or unknown command", () => {
    const hostile = "<script>alert(1)</script>";
    expect(answer(`/why ${hostile}`, s, cleanShift, verifyOk).join("\n")).not.toContain(hostile);
    expect(answer(hostile, s, cleanShift, verifyOk).join("\n")).not.toContain(hostile);
    expect(answer("/help", s, cleanShift, verifyOk).join("\n")).toContain("cannot merge, run or change anything");
  });

  it("answers /changed with both sections, or says there is nothing to show", () => {
    const finding = row({
      id: "GHSA-one",
      package: "lodash",
      decision: "affected",
      oracles: splitVote,
    });
    const s = summary({ findings: [finding] });
    const shift = flippedShift("GHSA-one", "bbbbbbb2222222");

    const text = answer("/changed", s, shift, verifyOk, { timeZone: "UTC" }).join("\n");
    expect(text).toContain("<b>Answers that changed</b>");
    expect(text).toContain("GHSA-one (lodash): not affected, then affected from 9:50 PM UTC, after the code moved to <code>bbbbbbb</code>.");
    expect(text).toContain("<b>Where the crew disagreed</b>");
    expect(text).toContain("Tracer, Prober and Refuter said the code cannot be reached. Tirion said it can. One objection is enough, so it counts as affected.");
    expect(answer("/changed", summary(), cleanShift, verifyOk).join("\n")).toBe("No answer changed, and nobody disagreed.");
    expect(answer("/help", summary(), cleanShift, verifyOk).join("\n")).toContain("/changed");
  });

  it("does not call a check that could not run a failed log", async () => {
    const s = summary({ findings: [] });
    const broken = () => { throw new Error("ENOENT: keys/lucubra.pub"); };
    const texts = [
      answer("/verify", s, cleanShift, broken).join("\n"),
      (await answer("/verify", s, cleanShift, async () => broken())).join("\n"),
    ];
    for (const text of texts) {
      expect(text).toContain("NOT CHECKED");
      expect(text).not.toMatch(/FAIL|PASS|leaves/);
      expect(text).not.toContain("ENOENT");
    }
  });

  it("reports FAIL and the counts when the injected verification fails", () => {
    const text = answer("/verify", s, cleanShift, () => ({
      ok: false,
      leaves: 2,
      treeHeads: 1,
      failures: ["bad leaf"],
      warnings: [],
    })).join("\n");
    expect(text).toContain("FAIL");
    expect(text).toContain("2 leaves");
    expect(text).toContain("1 tree head");
  });

  it("ignores a stranger without a reply or answerCallbackQuery", async () => {
    const controller = new AbortController();
    let calls = 0;
    const sendMessage = vi.fn(async () => ({ message_id: 1 }));
    const answerCallbackQuery = vi.fn(async () => true as const);
    const client = {
      getUpdates: async () => {
        calls++;
        if (calls === 1) {
          return [
            { update_id: 1, message: { message_id: 1, chat: { id: 999, type: "private" }, text: "/report" } },
            {
              update_id: 2,
              callback_query: {
                id: "cb1",
                message: { message_id: 2, chat: { id: 999, type: "private" } },
                data: "needs",
              },
            },
          ];
        }
        controller.abort();
        return [];
      },
      sendMessage,
      answerCallbackQuery,
    } as unknown as ListenClient;
    await listen({ client, chatId: 42, answer: () => ["should not send"], signal: controller.signal });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(answerCallbackQuery).not.toHaveBeenCalled();
  });

  it("backs off after a network error", async () => {
    const controller = new AbortController();
    const sleep = vi.fn(async (_ms: number) => {});
    let calls = 0;
    const client = {
      getUpdates: async () => {
        calls++;
        if (calls === 1) throw new Error("network down");
        controller.abort();
        return [];
      },
      sendMessage: vi.fn(async () => ({ message_id: 1 })),
      answerCallbackQuery: vi.fn(async () => true as const),
    } as unknown as ListenClient;
    await listen({ client, chatId: 42, answer: () => [], signal: controller.signal, sleep });
    expect(sleep).toHaveBeenCalledWith(1000);
  });
});

describe("pairing", () => {
  it("ignores a wrong code and accepts the exact code from a private chat", async () => {
    let calls = 0;
    const client = {
      getUpdates: async () => {
        calls++;
        if (calls === 1) {
          return [{ update_id: 1, message: { message_id: 1, chat: { id: 10, type: "private" }, text: "/start 000000" } }];
        }
        return [{ update_id: 2, message: { message_id: 2, chat: { id: 42, type: "private" }, text: "/start 123456" } }];
      },
    } as unknown as TelegramClient;
    await expect(waitForPairing(client, "123456", { timeoutMs: 1000 })).resolves.toBe(42);
  });
});

describe("voice", () => {
  it("writes a short handover with no advisory ids and includes the failed step", () => {
    const s = summary({
      findings: [
        row({ id: "GHSA-secret-1", decision: "not_affected" }),
        row({ id: "GHSA-secret-2", decision: "affected" }),
      ],
    });
    const script = voiceScript(s, failedShift("tracer"));
    expect(script.length).toBeLessThanOrEqual(VOICE_MAX_CHARS);
    expect(script).toContain("Two alerts came in.");
    expect(script).toContain("tracer step failed");
    expect(script).not.toContain("GHSA");
    expect(script).not.toContain("<");
    const sentences = script.split(/[.!?]+/).map((part) => part.trim()).filter(Boolean);
    expect(sentences.length).toBeGreaterThanOrEqual(3);
    expect(sentences.length).toBeLessThanOrEqual(6);
  });

  it("says which step failed and how often in words", () => {
    const epochs = Array.from({ length: 4 }, (_, i) => line(
      `2026-12-22T19:30:0${i + 1}.000Z`,
      "epoch",
      {
        task: "lucubra-plan",
        status: "failed",
        steps: [{ step: "fix", status: "failed", replayed: false, error: "boom" }],
      },
    ));
    const shift = readShift([
      line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      ...epochs,
      line("2026-12-22T19:30:06.000Z", "cycle.end", { cycle: 0, assess: "failed", replayed: false }),
      line("2026-12-22T19:30:07.000Z", "night.end", { cycles: 1 }),
    ].join("\n"));
    const script = voiceScript(summary(), shift);
    expect(script).toContain("The worst thing: the fix step failed four times.");
  });

  it("stays a short summary however bad the night was", () => {
    const steps = ["tracer", "refute", "fix"].map((step) => ({ step, count: 20, firstError: "boom" }));
    const shift = { ...cleanShift, failedSteps: steps, pullFailures: 3, fixFailures: 2 } as unknown as ShiftFacts;
    const s = summary({ verify: { ok: false, failures: ["bad"], warnings: [] }, fixes: [fix({ findingId: "GHSA-x", passed: false })] });
    const script = voiceScript(s, shift);
    expect(script.length).toBeLessThanOrEqual(VOICE_MAX_CHARS);
    expect(script).toMatch(/worst thing|went wrong/);
    expect(script).not.toContain("Nothing broke.");
  });

  it("counts report gaps when nothing failed", () => {
    const s = summary({
      sonarTaint: { ran: false, detail: "not configured", verdicts: [] },
      tirion: "off",
      verify: { ok: true, failures: [], warnings: ["careful"] },
      fixes: [fix({ findingId: "GHSA-gap", passed: true, ladder: [] })],
    });
    const script = voiceScript(s, cleanShift);
    expect(script).toContain("Nothing failed, but the report lists four gaps.");
  });

  it("says Nothing broke for the report's own clean-night line, and only then", () => {
    const clean = "Nothing broke: 1 cycle completed, no failures recorded.";
    expect(voiceScript(summary(), cleanShift, [clean])).toContain("Nothing broke.");
    expect(voiceScript(summary(), cleanShift, [])).toContain("Nothing broke.");
    expect(voiceScript(summary(), cleanShift, ["SonarQube main gate unknown."])).toContain("the report lists one gap.");
  });

  it("posts the script to ElevenLabs and returns bytes", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(Uint8Array.from([1, 2, 3]).buffer, { status: 200 }));
    const audio = await speak("Hello.", { apiKey: "secret", fetch });
    expect([...audio]).toEqual([1, 2, 3]);
    expect(fetch.mock.calls[0]?.[0]).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${DEFAULT_ELEVENLABS_VOICE}?output_format=opus_48000_64`);
    const init = fetch.mock.calls[0]?.[1];
    expect(init?.headers).toMatchObject({ "xi-api-key": "secret" });
    expect(JSON.parse(String(init?.body))).toEqual({ text: "Hello.", model_id: DEFAULT_ELEVENLABS_MODEL });
  });
});
describe("hidden prompt", () => {
  const terminal = () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: vi.fn() });
    const shown: string[] = [];
    const output = new PassThrough();
    output.on("data", (chunk: Buffer) => shown.push(chunk.toString("utf8")));
    return { input, output, shown, stdin: input as unknown as NodeJS.ReadStream };
  };
  const later = () => new Promise((resolve) => setTimeout(resolve, 200));

  it("drops keys pressed before the prompt and arrow keys, and never echoes", async () => {
    const { input, output, shown, stdin } = terminal();
    input.write("\u001b[A\u001b[D/start 182139\n");
    const answer = readHiddenLine("Key: ", stdin, output);
    await later();
    input.write("\u001b[Ase\u001bOCcret\u001b[3~X\u007f\r");
    expect(await answer).toBe("secret");
    expect(shown.join("")).toBe("Key: \n");
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it("does not take a pairing command for an ElevenLabs key", () => {
    expect(isElevenLabsKey("[A[D[D[D/start 182139")).toBe(false);
    expect(isElevenLabsKey(`sk_${"a1".repeat(24)}`)).toBe(true);
  });
});
