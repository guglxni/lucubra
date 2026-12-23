/**
 * Telegram delivery for the morning report.
 *
 * The Bot API token is part of the request URL, so errors in this module never
 * include that URL or the response body from a failed network request. Every
 * Bot API response is parsed with a contract before its result is used.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  TelegramApiEnvelope,
  TelegramChatId as TelegramChatIdSchema,
  TelegramCredentials,
  TelegramDeliveryState,
  TelegramEditResult,
  TelegramMessage,
  TelegramOk,
  TelegramUpdateList,
  TelegramUser,
  type TelegramChatId,
  type TelegramDeliveryState as TelegramDeliveryStateValue,
  type TelegramInlineKeyboardMarkup,
  type TelegramUpdate,
} from "../contracts.ts";
import type { NightSummary } from "../night.ts";
import { changedItems, disagreementItems, headline, needsItems, sleepLines, wrongItems } from "../report/morning.ts";
import { readShift, type ShiftFacts } from "../report/shift.ts";
import { nightLabel } from "../util/label.ts";
import type { SpeechFetch } from "./voice.ts";

export interface TelegramHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<TelegramHttpResponse>;
export type Sleep = (ms: number) => Promise<void>;

export interface TelegramClientOptions {
  token: string;
  fetch?: FetchLike;
  sleep?: Sleep;
  /** Per-request timeout. Defaults to 40 seconds. */
  timeoutMs?: number;
}

export interface SendMessageOptions {
  parseMode?: "HTML" | "MarkdownV2";
  replyMarkup?: TelegramInlineKeyboardMarkup;
  disableNotification?: boolean;
}

export interface EditMessageOptions extends SendMessageOptions {}

export interface SendFileOptions extends SendMessageOptions {
  filename?: string;
  caption?: string;
}

export interface GetUpdatesOptions {
  offset?: number;
  /** Long-poll seconds. The Bot API caps this at 50. */
  timeout?: number;
  allowedUpdates?: string[];
  signal?: AbortSignal;
}

export interface AnswerCallbackOptions {
  text?: string;
  showAlert?: boolean;
}

export interface TelegramClient {
  getMe(): Promise<TelegramUser>;
  sendMessage(chatId: TelegramChatId, text: string, options?: SendMessageOptions): Promise<TelegramMessage>;
  editMessageText(
    chatId: TelegramChatId,
    messageId: number,
    text: string,
    options?: EditMessageOptions,
  ): Promise<TelegramMessage | true>;
  sendVoice(
    chatId: TelegramChatId,
    voice: Uint8Array | Blob,
    options?: SendFileOptions,
  ): Promise<TelegramMessage>;
  sendDocument(
    chatId: TelegramChatId,
    document: Uint8Array | Blob,
    options?: SendFileOptions,
  ): Promise<TelegramMessage>;
  getUpdates(options?: GetUpdatesOptions): Promise<TelegramUpdate[]>;
  answerCallbackQuery(callbackQueryId: string, options?: AnswerCallbackOptions): Promise<true>;
  /** Put a button beside the message box that opens a Mini App in this chat. */
  setAppButton(chatId: TelegramChatId, text: string, url: string): Promise<true>;
}

const DEFAULT_TIMEOUT_MS = 40_000;
const BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{30,}/;

const defaultSleep: Sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A Bot API token is digits, a colon, then at least 30 token characters. */
export function isTelegramBotToken(token: string): boolean {
  return BOT_TOKEN_PATTERN.exec(token)?.[0] === token;
}

/** Validate the optional morning edition URL. Telegram web_app buttons require HTTPS. */
export function parseHttpsApp(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const candidate = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("--app must be an https URL");
  }
  if (parsed.protocol !== "https:" || parsed.hostname === "") {
    throw new Error("--app must be an https URL");
  }
  return candidate;
}

/**
 * First line of an error with secrets and Bot API URLs removed. This is the one
 * place error text is made safe to print or return to a caller.
 */
export function redactErrorText(
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  text = text.replace(/https?:\/\/api\.telegram\.org\/bot[^\s"']+/gi, "[telegram]");
  return (text.split("\n")[0] ?? "").trim();
}

function safeText(text: string, token: string): string {
  return redactErrorText(text, [token]).slice(0, 300);
}

function isMessageNotModified(value: unknown): boolean {
  return /message is not modified/i.test(value instanceof Error ? value.message : String(value));
}

function parseChatId(value: TelegramChatId): TelegramChatId {
  return TelegramChatIdSchema.parse(value);
}

/** Build a client. The token is only ever placed in the request URL. */
export function createTelegram(options: TelegramClientOptions): TelegramClient {
  const token = options.token;
  if (typeof token !== "string" || token === "") throw new Error("telegram: bot token is empty");
  if (!isTelegramBotToken(token)) throw new Error("that does not look like a bot token");
  const fetchImpl = options.fetch ?? (globalThis.fetch as FetchLike);
  if (typeof fetchImpl !== "function") throw new Error("telegram: fetch is not available");
  const sleep = options.sleep ?? defaultSleep;
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call<T>(
    method: string,
    payload: Record<string, unknown> | FormData | undefined,
    schema: z.ZodType<T>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = `https://api.telegram.org/bot${token}/${method}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const init: RequestInit = payload === undefined
        ? { method: "GET", signal: requestSignal }
        : payload instanceof FormData
          ? { method: "POST", body: payload, signal: requestSignal }
          : {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
              signal: requestSignal,
            };

      let response: TelegramHttpResponse;
      try {
        response = await fetchImpl(url, init);
      } catch {
        // A fetch failure can contain the request URL. Never include it here.
        throw new Error(`telegram ${method}: request failed`);
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw new Error(`telegram ${method}: HTTP ${response.status}: invalid response`);
      }
      const envelope = TelegramApiEnvelope.safeParse(raw);
      if (!envelope.success) {
        throw new Error(`telegram ${method}: HTTP ${response.status}: invalid response`);
      }

      if (response.status === 429 && attempt === 0) {
        const retryAfter = envelope.data.parameters?.retry_after;
        if (typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter >= 0) {
          await sleep(Math.round(retryAfter * 1000));
          continue;
        }
      }

      if (!response.ok || !envelope.data.ok || envelope.data.result === undefined) {
        const rawDescription = envelope.data.description ?? "request failed";
        if (method === "editMessageText" && isMessageNotModified(rawDescription)) return true as T;
        const description = safeText(rawDescription, token);
        throw new Error(`telegram ${method}: HTTP ${response.status}: ${description}`);
      }

      const result = schema.safeParse(envelope.data.result);
      if (!result.success) throw new Error(`telegram ${method}: invalid response`);
      return result.data;
    }
    throw new Error(`telegram ${method}: HTTP 429: request failed`);
  }

  function fileForm(
    chatId: TelegramChatId,
    field: "voice" | "document",
    data: Uint8Array | Blob,
    options: SendFileOptions,
  ): FormData {
    const form = new FormData();
    form.set("chat_id", String(parseChatId(chatId)));
    const blob = data instanceof Blob ? data : new Blob([data], { type: "audio/ogg" });
    form.set(field, blob, options.filename ?? (field === "voice" ? "handover.ogg" : "lucubra-report"));
    if (options.caption !== undefined) form.set("caption", options.caption);
    if (options.parseMode !== undefined) form.set("parse_mode", options.parseMode);
    if (options.replyMarkup !== undefined) form.set("reply_markup", JSON.stringify(options.replyMarkup));
    if (options.disableNotification !== undefined) {
      form.set("disable_notification", String(options.disableNotification));
    }
    return form;
  }

  function sendPayload(
    chatId: TelegramChatId,
    text: string,
    options: SendMessageOptions,
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = { chat_id: parseChatId(chatId), text };
    if (options.parseMode !== undefined) payload["parse_mode"] = options.parseMode;
    if (options.replyMarkup !== undefined) payload["reply_markup"] = options.replyMarkup;
    if (options.disableNotification !== undefined) payload["disable_notification"] = options.disableNotification;
    return payload;
  }

  function editPayload(
    chatId: TelegramChatId,
    messageId: number,
    text: string,
    options: EditMessageOptions,
  ): Record<string, unknown> {
    return { ...sendPayload(chatId, text, options), message_id: messageId };
  }

  return {
    async getMe() {
      return call("getMe", undefined, TelegramUser, defaultTimeout);
    },

    async sendMessage(chatId: TelegramChatId, text: string, sendOptions: SendMessageOptions = {}) {
      return call("sendMessage", sendPayload(chatId, text, sendOptions), TelegramMessage, defaultTimeout);
    },

    async editMessageText(
      chatId: TelegramChatId,
      messageId: number,
      text: string,
      editOptions: EditMessageOptions = {},
    ) {
      return call(
        "editMessageText",
        editPayload(chatId, messageId, text, editOptions),
        TelegramEditResult,
        defaultTimeout,
      );
    },

    async sendVoice(
      chatId: TelegramChatId,
      voice: Uint8Array | Blob,
      voiceOptions: SendFileOptions = {},
    ) {
      if (voice === undefined) throw new Error("telegram sendVoice: voice is required");
      return call("sendVoice", fileForm(chatId, "voice", voice, voiceOptions), TelegramMessage, defaultTimeout);
    },

    async sendDocument(
      chatId: TelegramChatId,
      document: Uint8Array | Blob,
      documentOptions: SendFileOptions = {},
    ) {
      if (document === undefined) throw new Error("telegram sendDocument: document is required");
      return call(
        "sendDocument",
        fileForm(chatId, "document", document, documentOptions),
        TelegramMessage,
        defaultTimeout,
      );
    },

    async getUpdates(updateOptions: GetUpdatesOptions = {}) {
      const payload: Record<string, unknown> = {};
      if (updateOptions.offset !== undefined) payload["offset"] = updateOptions.offset;
      if (updateOptions.timeout !== undefined) payload["timeout"] = updateOptions.timeout;
      if (updateOptions.allowedUpdates !== undefined) payload["allowed_updates"] = updateOptions.allowedUpdates;
      const timeoutMs = Math.max(defaultTimeout, ((updateOptions.timeout ?? 0) + 10) * 1000);
      return call("getUpdates", payload, TelegramUpdateList, timeoutMs, updateOptions.signal);
    },

    async answerCallbackQuery(callbackQueryId: string, answerOptions: AnswerCallbackOptions = {}) {
      const payload: Record<string, unknown> = { callback_query_id: callbackQueryId };
      if (answerOptions.text !== undefined) payload["text"] = answerOptions.text;
      if (answerOptions.showAlert !== undefined) payload["show_alert"] = answerOptions.showAlert;
      return call("answerCallbackQuery", payload, TelegramOk, defaultTimeout);
    },

    async setAppButton(chatId: TelegramChatId, text: string, url: string) {
      const payload = { chat_id: chatId, menu_button: { type: "web_app", text, web_app: { url } } };
      return call("setChatMenuButton", payload, TelegramOk, defaultTimeout);
    },
  };
}

/** Path of the one credentials file. The token is never read from the environment. */
export function telegramCredentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["LUCUBRA_TELEGRAM_FILE"]?.trim();
  return override && override !== "" ? override : join(homedir(), ".lucubra", "telegram.json");
}

/** Read and parse credentials, refusing a file that group or others can access. */
export function readTelegramCredentials(path: string = telegramCredentialsPath()): TelegramCredentials | null {
  if (!existsSync(path)) return null;
  let mode: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error("not a file");
    mode = stat.mode;
  } catch {
    throw new Error(`telegram credentials at ${path} cannot be read`);
  }
  if ((mode & 0o077) !== 0) {
    throw new Error(`telegram credentials at ${path} are accessible by group or others; run chmod 600 ${path}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`telegram credentials at ${path} are not valid JSON`);
  }
  const parsed = TelegramCredentials.safeParse(json);
  if (!parsed.success) throw new Error(`telegram credentials at ${path} are invalid`);
  return parsed.data;
}

/** Write credentials with mode 0600, including when the file already existed. */
export function writeTelegramCredentials(
  credentials: TelegramCredentials,
  path: string = telegramCredentialsPath(),
): void {
  const parsed = TelegramCredentials.parse(credentials);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export interface ReportOptions {
  [key: string]: unknown;
  repoUrl?: string;
  repository?: string | { owner: string; repo?: string; name?: string };
  repo?: string | { owner: string; repo?: string; name?: string };
  github?: { owner: string; repo: string };
  githubRepo?: string;
  timeZone?: string;
  /** HTTPS URL for the optional morning edition web app button. */
  appUrl?: string;
  /** Test seam. The hard limit is always 4096 characters. */
  maxChars?: number;
}

interface GitHubRepo {
  owner: string;
  repo: string;
}

interface ReportSection {
  title: string;
  lines: string[];
  /** Leading lines that must stay, for example the first failed step. */
  pinned: number;
  dropped: number;
}

export interface DeliveryResult {
  status: "sent" | "edited" | "unchanged";
  messageId: number;
  voiceMessageId?: number;
  /** The text was delivered, but the bonus voice note failed. */
  voiceError?: string;
  sha256: string;
}

export interface DeliveryClient {
  sendMessage(chatId: TelegramChatId, text: string, options?: SendMessageOptions): Promise<{ message_id: number }>;
  editMessageText?(
    chatId: TelegramChatId,
    messageId: number,
    text: string,
    options?: EditMessageOptions,
  ): Promise<unknown>;
  sendVoice?(
    chatId: TelegramChatId,
    voice: Uint8Array | Blob,
    options?: SendFileOptions,
  ): Promise<{ message_id: number }>;
}

export interface DeliverReportDeps {
  [key: string]: unknown;
  client?: DeliveryClient;
  credentials?: TelegramCredentials;
  chatId?: TelegramChatId;
  /** Test seam: use these instead of reading runs/<date> files. */
  summary?: NightSummary;
  shift?: ShiftFacts | null;
  /** false for --no-voice. A missing ElevenLabs key also means no voice note. */
  voice?: boolean;
  elevenLabsKey?: string | null;
  voiceId?: string;
  fetch?: FetchLike;
  sleep?: Sleep;
  repoUrl?: string;
  timeZone?: string;
  appUrl?: string;
  reportOptions?: ReportOptions;
}

const TELEGRAM_MESSAGE_LIMIT = 4096;

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape a line, turning balanced `code` spans into Telegram HTML. */
export function formatTelegramLine(value: string): string {
  const parts = value.split("`");
  if (parts.length % 2 === 0) return escapeHtml(value);
  return parts
    .map((part, index) => (index % 2 === 1 ? `<code>${escapeHtml(part)}</code>` : escapeHtml(part)))
    .join("");
}

/** Sleep-through lines without the advisory id list, which /why answers. */
export function sleepLinesForChat(summary: NightSummary): string[] {
  return sleepLines(summary).map((line) => {
    const at = line.lastIndexOf("Advisories:");
    return at < 0 ? line : line.slice(0, at).trimEnd();
  });
}

function oneLine(text: string, max = 600): string {
  const flat = text.split("\n").map((part) => part.trim()).filter(Boolean).join(" ");
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

function nightFailed(summary: NightSummary, shift: ShiftFacts | null): boolean {
  if (!summary.verify.ok) return true;
  if (!shift || shift.eventCount === 0) return false;
  return shift.cyclesSucceeded === 0;
}

function repoPart(value: string): string | null {
  return /^[A-Za-z0-9_.-]+$/.test(value) ? value : null;
}

function normalizeGitHubRepo(value: string | undefined): GitHubRepo | null {
  if (!value) return null;
  let text = value.trim();
  if (text === "") return null;
  const direct = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text);
  if (direct) {
    const owner = repoPart(direct[1]!);
    const repo = repoPart(direct[2]!.replace(/\.git$/i, ""));
    return owner && repo ? { owner, repo } : null;
  }
  text = text.replace(/^git@github\.com:/i, "https://github.com/").replace(/^git:\/\/github\.com\//i, "https://github.com/");
  text = text.replace(/^(?:www\.)?github\.com\//i, "https://github.com/");
  while (text.endsWith("/")) text = text.slice(0, -1);
  text = text.replace(/\.git$/i, "");
  const match = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)$/i.exec(text);
  if (!match) return null;
  const owner = repoPart(match[1]!);
  const repo = repoPart(match[2]!);
  return owner && repo ? { owner, repo } : null;
}

function githubRepo(options: ReportOptions): GitHubRepo | null {
  if (options.github) {
    const owner = repoPart(options.github.owner);
    const repo = repoPart(options.github.repo);
    if (owner && repo) return { owner, repo };
  }
  const candidate = options.repoUrl ?? options.repository ?? options.repo ?? options.githubRepo;
  if (typeof candidate === "string") return normalizeGitHubRepo(candidate);
  if (candidate && typeof candidate === "object") {
    const owner = repoPart(candidate.owner);
    const repo = repoPart(candidate.repo ?? candidate.name ?? "");
    if (owner && repo) return { owner, repo };
  }
  return null;
}

function pullRequestUrl(repo: GitHubRepo | null, pullRequest: number): string | null {
  if (!repo || !Number.isInteger(pullRequest) || pullRequest <= 0) return null;
  return `https://github.com/${repo.owner}/${repo.repo}/pull/${pullRequest}`;
}

function needsHtml(summary: NightSummary, options: ReportOptions): string[] {
  const items = needsItems(summary);
  if (items.length === 0) return ["Nothing needs you."];
  const repo = githubRepo(options);
  return items.map((item) => {
    const raw = oneLine(item, 650);
    let html = formatTelegramLine(raw);
    const fix = summary.fixes.find((candidate) => raw.includes(candidate.findingId));
    if (!fix) return html;
    if (fix.pullRequest) {
      const label = `pull request #${fix.pullRequest}`;
      const url = pullRequestUrl(repo, fix.pullRequest);
      if (url) {
        const anchor = `<a href="${url}">${escapeHtml(label)}</a>`;
        html = raw.includes(label) ? html.replace(escapeHtml(label), anchor) : `${html} Pull request: ${anchor}.`;
      }
    } else if (!raw.includes(fix.branch)) {
      html = `${html} Branch: ${escapeHtml(fix.branch)}.`;
    }
    return html;
  });
}

function itemLines(lines: string[]): string[] {
  return lines.map((line) => `• ${formatTelegramLine(oneLine(line))}`);
}

function htmlItems(lines: string[]): string[] {
  return lines.map((line) => `• ${line}`);
}

function renderSection(section: ReportSection): string {
  const lines = [`<b>${escapeHtml(section.title)}</b>`, ...section.lines];
  if (section.dropped > 0) lines.push(`• ... ${section.dropped} more ${section.dropped === 1 ? "line" : "lines"} left out`);
  return lines.join("\n");
}

function shiftLine(summary: NightSummary, shift: ShiftFacts | null): string {
  const spend = `$${summary.budget.spentUsd.toFixed(2)} of $${summary.budget.capUsd.toFixed(2)}`;
  if (!shift || shift.eventCount === 0) return `Shift: no run log; spend ${spend}.`;
  const hours = Number.isFinite(shift.hours) ? shift.hours : shift.durationMs / 3600_000;
  return `Shift: ${hours.toFixed(1)} hours on duty; cycles: ${shift.cyclesStarted} started, ${shift.cyclesSucceeded} succeeded, ${shift.cyclesFailed} failed; spend ${spend}.`;
}

function logLine(summary: NightSummary, date: string): string {
  const entries = summary.treeHead ? summary.treeHead.size : 0;
  return `Log ${summary.verify.ok ? "verifies" : "FAILS"}: ${entries} ${entries === 1 ? "entry" : "entries"} for ${date}.`;
}

function buildReport(summary: NightSummary, shift: ShiftFacts | null, date: string, options: ReportOptions): string {
  const failed = nightFailed(summary, shift);
  const status = [
    failed ? "Night failed." : "",
    summary.verify.ok ? "" : "Evidence log FAILS verification.",
  ].filter(Boolean).join(" ");
  const first = `${status ? `<b>${escapeHtml(status)}</b> ` : ""}${escapeHtml(oneLine(headline(summary, shift), 700))}`;

  const wrong = itemLines(wrongItems(summary, shift, options.timeZone));
  const sleep = itemLines(sleepLinesForChat(summary));
  const sections: ReportSection[] = [
    { title: "Needs you", lines: htmlItems(needsHtml(summary, options)), pinned: 0, dropped: 0 },
  ];
  const changed = itemLines(changedItems(summary, shift, options.timeZone));
  if (changed.length > 0) {
    sections.push({ title: "Answers that changed", lines: changed, pinned: 0, dropped: 0 });
  }
  sections.push({ title: "What went wrong", lines: wrong, pinned: wrong.length > 0 ? 1 : 0, dropped: 0 });
  const disagreements = itemLines(disagreementItems(summary));
  if (disagreements.length > 0) {
    sections.push({ title: "Where the crew disagreed", lines: disagreements, pinned: 0, dropped: 0 });
  }
  sections.push({ title: "What we let you sleep through", lines: sleep, pinned: 0, dropped: 0 });
  const tail = [escapeHtml(shiftLine(summary, shift)), escapeHtml(logLine(summary, date))];
  const limit = Math.min(TELEGRAM_MESSAGE_LIMIT, Math.max(1, options.maxChars ?? TELEGRAM_MESSAGE_LIMIT));

  const body = () => sections.map(renderSection).join("\n\n");
  const render = () => [first, "", body(), "", ...tail].join("\n");
  let text = render();
  while (text.length > limit) {
    let longest: ReportSection | null = null;
    let longestLength = -1;
    for (const section of sections) {
      if (section.lines.length <= section.pinned) continue;
      const length = renderSection(section).length;
      if (length > longestLength) {
        longest = section;
        longestLength = length;
      }
    }
    if (!longest) break;
    longest.lines.splice(longest.lines.length - 1, 1);
    longest.dropped++;
    text = render();
  }

  // Every remaining line was already length-limited as plain text before it was
  // escaped, so this is only a last resort for a caller-supplied tiny limit.
  if (text.length > limit) {
    const room = Math.max(0, limit - tail.join("\n").length - 8);
    const plainFirst = oneLine(headline(summary, shift), Math.max(0, room));
    text = [escapeHtml(plainFirst), "", body(), "", ...tail].join("\n");
  }
  return text;
}

export type ReportMessageList = string[] & {
  readonly text: string;
  readonly replyMarkup: TelegramInlineKeyboardMarkup;
  readonly reply_markup: TelegramInlineKeyboardMarkup;
};

/** One Telegram HTML message. The array shape leaves room for callers to send it. */
export function reportMessages(
  summary: NightSummary,
  shift: ShiftFacts | null,
  date: string,
  options: ReportOptions = {},
): ReportMessageList {
  const text = buildReport(summary, shift, nightLabel(date), options);
  const messages = [text] as ReportMessageList;
  const keyboard = reportKeyboard(summary, options, shift);
  Object.defineProperties(messages, {
    text: { value: text, enumerable: false },
    replyMarkup: { value: keyboard, enumerable: false },
    reply_markup: { value: keyboard, enumerable: false },
  });
  return messages;
}

export function reportMessage(
  summary: NightSummary,
  shift: ShiftFacts | null,
  date: string,
  options: ReportOptions = {},
): string {
  return buildReport(summary, shift, nightLabel(date), options);
}

/** Inline buttons for the report. Callback data names match the bot commands. */
export function reportKeyboard(summary: NightSummary, options: ReportOptions = {}, shift: ShiftFacts | null = null): TelegramInlineKeyboardMarkup {
  const rows: TelegramInlineKeyboardMarkup["inline_keyboard"] = [];
  const appUrl = parseHttpsApp(options.appUrl);
  if (appUrl) {
    rows.push([{ text: "Open the morning edition", web_app: { url: appUrl } }]);
  }
  rows.push(
    [
      { text: "Needs you", callback_data: "needs" },
      { text: "What went wrong", callback_data: "wrong" },
    ],
    [
      { text: "Why was each cleared?", callback_data: "why" },
      { text: "Is the log intact?", callback_data: "verify" },
    ],
  );
  if (changedItems(summary, shift, options.timeZone).length > 0 || disagreementItems(summary).length > 0) {
    rows.push([{ text: "What changed", callback_data: "changed" }]);
  }
  const repo = githubRepo(options);
  const seen = new Set<number>();
  for (const fix of summary.fixes) {
    if (!fix.pullRequest || seen.has(fix.pullRequest)) continue;
    const url = pullRequestUrl(repo, fix.pullRequest);
    if (!url) continue;
    seen.add(fix.pullRequest);
    const label = oneLine(`PR #${fix.pullRequest}: ${fix.findingId}`, 56);
    rows.push([{ text: label, url }]);
  }
  return { inline_keyboard: rows };
}

function readShiftFile(root: string, label: string): ShiftFacts | null {
  const runFile = join(root, "runs", `${label}.jsonl`);
  return existsSync(runFile) ? readShift(readFileSync(runFile, "utf8")) : null;
}

export function loadReportInputs(root: string, date: string): { summary: NightSummary; shift: ShiftFacts | null } {
  const label = nightLabel(date);
  const summaryFile = join(root, "runs", `${label}.summary.json`);
  if (!existsSync(summaryFile)) throw new Error(`no summary for ${label} at runs/${label}.summary.json`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(summaryFile, "utf8"));
  } catch {
    throw new Error(`summary for ${label} is not valid JSON`);
  }
  const record = parsed as Partial<NightSummary> | null;
  if (!record || !Array.isArray(record.findings) || !record.verify || typeof record.verify !== "object") {
    throw new Error(`summary for ${label} is invalid`);
  }
  const shift = readShiftFile(root, label);
  return { summary: parsed as NightSummary, shift };
}

function readRepoUrl(root: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(root, "lucubra.config.json"), "utf8")) as { repoUrl?: unknown };
    return typeof raw.repoUrl === "string" ? raw.repoUrl : undefined;
  } catch {
    return undefined;
  }
}

function deliveryStatePath(root: string, date: string): string {
  return join(root, "report", `${nightLabel(date)}.telegram.json`);
}

function readDeliveryState(path: string): TelegramDeliveryStateValue | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("telegram delivery state is not valid JSON");
  }
  const state = TelegramDeliveryState.safeParse(parsed);
  if (!state.success) throw new Error("telegram delivery state is invalid");
  return state.data;
}

function writeDeliveryState(path: string, state: TelegramDeliveryStateValue): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

export function deliverySha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sameChat(a: TelegramChatId, b: TelegramChatId): boolean {
  return String(a) === String(b);
}

/**
 * Deliver one finished night. The state file is written after each successful
 * send so a normal rerun edits instead of duplicating the message.
 *
 * Telegram has no idempotency key here. If the process dies after Telegram
 * accepts sendMessage but before the state write, a second message is possible.
 * This is duplicate avoidance for normal reruns, not an exactly-once claim.
 */
export async function deliverReport(
  root: string,
  date: string,
  deps: DeliverReportDeps = {},
): Promise<DeliveryResult> {
  const label = nightLabel(date);
  const { summary, shift } = deps.summary
    ? { summary: deps.summary, shift: deps.shift !== undefined ? deps.shift : readShiftFile(root, label) }
    : loadReportInputs(root, label);
  const statePath = deliveryStatePath(root, label);
  const prior = readDeliveryState(statePath);
  const credentials = deps.credentials ?? (deps.client ? null : readTelegramCredentials());
  const client = deps.client ?? (credentials
    ? createTelegram({
        token: credentials.token,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
      })
    : null);
  const chatId = deps.chatId ?? credentials?.chatId ?? prior?.chatId;
  if (!client || chatId === undefined) {
    throw new Error(`no Telegram credentials at ${telegramCredentialsPath()}`);
  }

  const repoUrl = deps.repoUrl ?? deps.reportOptions?.repoUrl ?? readRepoUrl(root);
  const appUrl = deps.appUrl ?? deps.reportOptions?.appUrl;
  const options: ReportOptions = {
    ...deps.reportOptions,
    ...(repoUrl ? { repoUrl } : {}),
    ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
    ...(appUrl ? { appUrl } : {}),
  };
  const text = reportMessage(summary, shift, label, options);
  const keyboard = reportKeyboard(summary, options, shift);
  const sha256 = deliverySha256(text);
  const sendOptions = { parseMode: "HTML" as const, replyMarkup: keyboard };
  const elevenLabsKey = deps.elevenLabsKey !== undefined ? deps.elevenLabsKey : credentials?.elevenLabsKey;
  const voiceSecrets = [elevenLabsKey, credentials?.token];

  const tryVoice = async (
    state: TelegramDeliveryStateValue,
  ): Promise<{ state: TelegramDeliveryStateValue; voiceError?: string }> => {
    try {
      if (!client.sendVoice) throw new Error("telegram client cannot send a voice note");
      const sendVoice = client.sendVoice.bind(client);
      const { speak, voiceScript } = await import("./voice.ts");
      const audio = await speak(voiceScript(summary, shift), {
        apiKey: elevenLabsKey!,
        ...(deps.voiceId ? { voiceId: deps.voiceId } : {}),
        ...(deps.fetch ? { fetch: deps.fetch as unknown as SpeechFetch } : {}),
      });
      const voice = await sendVoice(chatId, audio);
      const next = { ...state, voiceMessageId: voice.message_id };
      writeDeliveryState(statePath, next);
      return { state: next };
    } catch (error) {
      return { state, voiceError: redactErrorText(error, voiceSecrets) || "voice note failed" };
    }
  };

  if (prior && sameChat(prior.chatId, chatId) && prior.sha256 === sha256) {
    let state = prior;
    let voiceError: string | undefined;
    if (!prior.voiceMessageId && deps.voice !== false && elevenLabsKey) {
      const attempt = await tryVoice(prior);
      state = attempt.state;
      voiceError = attempt.voiceError;
    }
    return {
      status: "unchanged",
      messageId: prior.messageId,
      ...(state.voiceMessageId ? { voiceMessageId: state.voiceMessageId } : {}),
      ...(voiceError ? { voiceError } : {}),
      sha256,
    };
  }

  if (prior && sameChat(prior.chatId, chatId)) {
    if (!client.editMessageText) throw new Error("telegram client cannot edit a message");
    let edited: unknown;
    try {
      edited = await client.editMessageText(chatId, prior.messageId, text, sendOptions);
    } catch (error) {
      if (!isMessageNotModified(error)) throw error;
      edited = true;
    }
    const next: TelegramDeliveryStateValue = { ...prior, chatId, messageId: prior.messageId, sha256 };
    writeDeliveryState(statePath, next);
    return {
      status: edited === true ? "unchanged" : "edited",
      messageId: prior.messageId,
      ...(prior.voiceMessageId ? { voiceMessageId: prior.voiceMessageId } : {}),
      sha256,
    };
  }

  const sent = await client.sendMessage(chatId, text, sendOptions);
  let state: TelegramDeliveryStateValue = { chatId, messageId: sent.message_id, sha256 };
  writeDeliveryState(statePath, state);

  let voiceError: string | undefined;
  if (deps.voice !== false && elevenLabsKey) {
    const attempt = await tryVoice(state);
    state = attempt.state;
    voiceError = attempt.voiceError;
  }

  return {
    status: "sent",
    messageId: sent.message_id,
    ...(state.voiceMessageId ? { voiceMessageId: state.voiceMessageId } : {}),
    ...(voiceError ? { voiceError } : {}),
    sha256,
  };
}