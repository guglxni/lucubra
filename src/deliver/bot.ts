/**
 * Read-only Telegram bot for the morning report. Commands and callback buttons
 * only read the summary, shift and a freshly injected log verification. There
 * is deliberately no merge, run, shell or file-changing operation here.
 */
import type { VerifyReport } from "../audit/verify.ts";
import type { TelegramChatId, TelegramInlineKeyboardMarkup, TelegramUpdate } from "../contracts.ts";
import type { NightSummary } from "../night.ts";
import { changedItems, debateLines, disagreementItems, fixedItems, learnedItems, lessonsStatus, needsItems, wrongItems } from "../report/morning.ts";
import type { ShiftFacts } from "../report/shift.ts";
import {
  escapeHtml,
  formatTelegramLine,
  reportMessages,
  sleepLinesForChat,
  type AnswerCallbackOptions,
  type GetUpdatesOptions,
  type ReportOptions,
  type SendMessageOptions,
} from "./telegram.ts";

export type VerifyFunction = () => VerifyReport | Promise<VerifyReport>;
export type CommandAnswer = (command: string) => string[] | Promise<string[]>;

export interface ListenClient {
  getUpdates(options?: GetUpdatesOptions): Promise<unknown>;
  sendMessage(chatId: TelegramChatId, text: string, options?: SendMessageOptions): Promise<unknown>;
  answerCallbackQuery(callbackQueryId: string, options?: AnswerCallbackOptions): Promise<unknown>;
}

export interface AnswerOptions extends ReportOptions {}

export interface ListenOptions {
  [key: string]: unknown;
  client: ListenClient;
  chatId: TelegramChatId;
  answer?: CommandAnswer;
  /** Alias for answer. */
  onCommand?: CommandAnswer;
  /** Alias for answer. */
  onMessage?: CommandAnswer;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  /** Long-poll seconds. The task fixes this at 30. */
  timeoutSeconds?: number;
  backoffMs?: number;
  maxBackoffMs?: number;
  onError?: (error: unknown) => void;
  replyMarkup?: (command: string) => TelegramInlineKeyboardMarkup | undefined;
}

const HELP = [
  "<b>Lucubra</b>",
  "I send the morning report and answer read-only questions about it.",
  "Try /report, /needs, /wrong, /slept, /why &lt;advisory id or CVE alias&gt;, /changed, or /verify.",
  "I cannot merge, run or change anything.",
].join("\n");

const UNKNOWN = "I did not recognise that. Try /help.";
const NO_REPORT = "No morning report is available yet.";

interface ParsedCommand {
  name: string;
  argument: string;
}

function parseCommand(command: string): ParsedCommand {
  const trimmed = command.trim();
  const body = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
  let split = -1;
  for (let i = 0; i < body.length; i++) {
    if (/\s/.test(body[i]!)) {
      split = i;
      break;
    }
  }
  const name = (split < 0 ? body : body.slice(0, split)).toLowerCase();
  const argument = split < 0 ? "" : body.slice(split).trim();
  return { name, argument };
}

function oneLine(text: string, max = 1200): string {
  const flat = text.split("\n").map((part) => part.trim()).filter(Boolean).join(" ");
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

function pack(title: string, lines: string[]): string[] {
  const heading = `<b>${escapeHtml(oneLine(title, 200))}</b>`;
  const body = lines.length > 0 ? lines : ["Nothing to report."];
  const format = (text: string): string => `• ${formatTelegramLine(oneLine(text))}`;
  const messages: string[] = [];
  let current = heading;
  const fitted = (text: string, room: number): string => {
    const full = format(text);
    if (full.length <= room) return full;
    if (room <= 5) return "";
    let raw = oneLine(text);
    let html = format(raw);
    while (html.length + 3 > room && raw.length > 0) {
      const over = html.length + 3 - room;
      raw = raw.slice(0, Math.max(0, raw.length - Math.max(1, Math.ceil(over / 5))));
      html = format(raw);
    }
    return html.length + 3 <= room ? `${html}...` : "";
  };

  for (const line of body) {
    let html = format(line);
    if (current !== heading && current.length + 1 + html.length > 4096) {
      messages.push(current);
      current = heading;
    }
    if (current.length + 1 + html.length > 4096) {
      html = fitted(line, 4096 - current.length - 1);
      if (html !== "") current += `\n${html}`;
      messages.push(current);
      current = heading;
      continue;
    }
    current += `\n${html}`;
  }
  messages.push(current);
  return messages;
}

function section(title: string, lines: string[], empty: string): string[] {
  return pack(title, lines.length > 0 ? lines : [empty]);
}

function changedAnswer(summary: NightSummary, shift: ShiftFacts | null, options: AnswerOptions): string[] {
  const changed = changedItems(summary, shift, options.timeZone);
  const disagreements = disagreementItems(summary);
  if (changed.length === 0 && disagreements.length === 0) {
    return ["No answer changed, and nobody disagreed."];
  }
  const messages: string[] = [];
  if (changed.length > 0) messages.push(...section("Answers that changed", changed, ""));
  if (disagreements.length > 0) messages.push(...section("Where the crew disagreed", disagreements, ""));
  return messages;
}

function extraReportMessages(summary: NightSummary): string[] {
  const messages: string[] = [];
  const fixed = fixedItems(summary);
  if (fixed.length > 0) messages.push(...section("Fixed since the last answer", fixed, ""));
  const learned = learnedItems(summary);
  if (learned !== null) {
    messages.push(...section("Learned tonight", [...learned, ...lessonsStatus(summary)], ""));
  }
  return messages;
}

function whyOne(summary: NightSummary, query: string): string[] {
  const wanted = query.toUpperCase();
  const finding = summary.findings.find((item) =>
    item.id.toUpperCase() === wanted || (item.aliases ?? []).some((alias) => alias.toUpperCase() === wanted));
  if (!finding) return ["No advisory in this report matches that id."];
  const aliasList = finding.aliases ?? [];
  const aliases = aliasList.length > 0 ? ` (${aliasList.join(", ")})` : "";
  const lines = [
    `${finding.id}${aliases}: ${finding.decision}`,
    `Reason: ${finding.reason}`,
  ];
  const oracles = finding.oracles ?? [];
  if (oracles.length === 0) lines.push("No checks were recorded.");
  for (const oracle of oracles) {
    const detail = oracle.detail.trim();
    lines.push(`${oracle.oracle}: ${oracle.verdict} (${oracle.kind})${detail ? `: ${detail}` : ""}`);
  }
  lines.push(...debateLines(finding));
  return pack(`Why ${finding.id}`, lines);
}

function whyAll(summary: NightSummary): string[] {
  const cleared = summary.findings.filter((finding) => finding.decision === "not_affected");
  if (cleared.length === 0) return ["No findings were cleared as not affected."];
  const lines = cleared.map((finding) => `${finding.id}: ${finding.reason}`);
  return pack("Why each was cleared", lines);
}

function verifyMessage(report: VerifyReport): string {
  if (!report || typeof report !== "object") return failedVerify();
  const failures = Array.isArray(report.failures) ? report.failures.length : 0;
  const leaves = Number.isFinite(report.leaves) ? report.leaves : 0;
  const treeHeads = Number.isFinite(report.treeHeads) ? report.treeHeads : 0;
  return [
    "<b>Log verification</b>",
    `${report.ok ? "PASS" : "FAIL"}: ${leaves} leaves, ${treeHeads} ${treeHeads === 1 ? "tree head" : "tree heads"}${report.ok ? "" : `, ${failures} ${failures === 1 ? "failure" : "failures"}`}.`,
  ].join("\n");
}

/** Not a verdict: a check that could not run says nothing about the log. */
function failedVerify(): string {
  return [
    "<b>Log verification</b>",
    "NOT CHECKED: the check could not run, so this does not say whether the log is intact. The terminal running the bot shows why.",
  ].join("\n");
}

function runVerify(verify: VerifyFunction): string[] | Promise<string[]> {
  let result: VerifyReport | Promise<VerifyReport>;
  try {
    result = verify();
  } catch {
    return [failedVerify()];
  }
  if (result && typeof (result as Promise<VerifyReport>).then === "function") {
    return (result as Promise<VerifyReport>).then((report) => [verifyMessage(report)]).catch(() => [failedVerify()]);
  }
  return [verifyMessage(result as VerifyReport)];
}

export function answer(
  command: string,
  summary: NightSummary,
  shift: ShiftFacts | null,
  verify: () => VerifyReport,
  options?: AnswerOptions,
): string[];
export function answer(
  command: string,
  summary: NightSummary,
  shift: ShiftFacts | null,
  verify: () => Promise<VerifyReport>,
  options?: AnswerOptions,
): Promise<string[]>;
/** Answer one command or callback name. Unknown input is never echoed. */
export function answer(
  command: string,
  summary: NightSummary,
  shift: ShiftFacts | null,
  verify: VerifyFunction,
  options: AnswerOptions = {},
): string[] | Promise<string[]> {
  const { name, argument } = parseCommand(command);
  switch (name) {
    case "start":
    case "help":
      return [HELP];
    case "report": {
      const messages = reportMessages(summary, shift, summary.date, options);
      const extra = extraReportMessages(summary);
      return extra.length === 0 ? messages : [...messages, ...extra];
    }
    case "needs":
      return section("Needs you", needsItems(summary), "Nothing needs you.");
    case "wrong":
      return section("What went wrong", wrongItems(summary, shift, options.timeZone), "Nothing went wrong.");
    case "slept":
      return section("What we let you sleep through", sleepLinesForChat(summary), "No findings were cleared as not affected.");
    case "changed":
      return changedAnswer(summary, shift, options);
    case "why":
      return argument === "" ? whyAll(summary) : whyOne(summary, argument);
    case "verify":
      return runVerify(verify);
    default:
      return [UNKNOWN];
  }
}

function isAllowedChat(chat: { id: number; type?: string } | undefined, chatId: TelegramChatId): boolean {
  return chat !== undefined && chat.type === "private" && String(chat.id) === String(chatId);
}

function abortableSleep(ms: number, signal: AbortSignal | undefined, sleep?: (ms: number) => Promise<void>): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  if (sleep) return sleep(ms);
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    const onAbort = () => done();
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Long-poll Telegram until aborted. Only the configured private chat is
 * answered. Other chats and callback queries are ignored without any reply.
 */
export async function listen(options: ListenOptions): Promise<void> {
  const {
    client,
    chatId,
    signal,
    onError,
    replyMarkup,
  } = options;
  const answerCommand = options.answer ?? options.onCommand ?? options.onMessage;
  if (!answerCommand) throw new Error("listen needs an answer callback");
  const timeoutSeconds = options.timeoutSeconds ?? 30;
  const baseBackoff = options.backoffMs ?? 1000;
  const maxBackoff = options.maxBackoffMs ?? 30_000;
  let offset: number | undefined;
  let failures = 0;

  while (!signal?.aborted) {
    let updates: TelegramUpdate[] = [];
    try {
      updates = (await client.getUpdates({
        ...(offset !== undefined ? { offset } : {}),
        timeout: timeoutSeconds,
        allowedUpdates: ["message", "callback_query"],
        ...(signal ? { signal } : {}),
      })) as TelegramUpdate[];
      failures = 0;
    } catch (error) {
      if (signal?.aborted) break;
      failures++;
      try {
        onError?.(error);
      } catch {
        // Reporting an error must not stop the listener.
      }
      const delay = Math.min(maxBackoff, baseBackoff * 2 ** Math.max(0, failures - 1));
      await abortableSleep(delay, signal, options.sleep);
      continue;
    }

    for (const update of updates) {
      if (offset === undefined || update.update_id >= offset) offset = update.update_id + 1;
      try {
        if (update.message) {
          const message = update.message;
          if (!isAllowedChat(message.chat, chatId)) continue;
          if (typeof message.text !== "string") continue;
          const replies = await answerCommand(message.text);
          const markup = replyMarkup?.(message.text);
          for (let i = 0; i < replies.length; i++) {
            await client.sendMessage(chatId, replies[i]!, {
              parseMode: "HTML",
              ...(i === 0 && markup ? { replyMarkup: markup } : {}),
            });
          }
          continue;
        }

        const callback = update.callback_query;
        if (!callback) continue;
        const chat = callback.message?.chat;
        if (!isAllowedChat(chat, chatId)) continue;
        if (callback.from?.id !== undefined && chat && String(callback.from.id) !== String(chat.id)) continue;
        await client.answerCallbackQuery(callback.id);
        const command = typeof callback.data === "string" ? callback.data : "help";
        const replies = await answerCommand(command);
        const markup = replyMarkup?.(command);
        for (let i = 0; i < replies.length; i++) {
          await client.sendMessage(chatId, replies[i]!, {
            parseMode: "HTML",
            ...(i === 0 && markup ? { replyMarkup: markup } : {}),
          });
        }
      } catch (error) {
        try {
          onError?.(error);
        } catch {
          // Keep serving later updates.
        }
      }
    }
  }
}
