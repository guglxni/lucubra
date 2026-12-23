/**
 * `lucubra telegram`: pair a bot, deliver one finished night, or listen for
 * read-only questions. The bot token is typed without echo and is never taken
 * from an argument or the environment.
 */
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadPublicKey } from "../audit/dsse.ts";
import { verifyLog } from "../audit/verify.ts";
import type { TelegramChatId, TelegramCredentials, TelegramUpdate } from "../contracts.ts";
import type { NightSummary } from "../night.ts";
import { answer, listen } from "../deliver/bot.ts";
import { nightDate } from "./commands.ts";
import {
  createTelegram,
  deliverReport,
  isTelegramBotToken,
  loadReportInputs,
  parseHttpsApp,
  readTelegramCredentials,
  redactErrorText,
  reportKeyboard,
  telegramCredentialsPath,
  writeTelegramCredentials,
  type TelegramClient,
} from "../deliver/telegram.ts";
import { isElevenLabsKey, speak } from "../deliver/voice.ts";
import { nightLabel } from "../util/label.ts";
import { confinePath } from "../util/safe-path.ts";

export const TELEGRAM_USAGE = `usage: lucubra telegram <setup|send|listen> [options]
  setup                 pair this terminal with one private Telegram chat
  setup --voice         add or replace only the ElevenLabs key for the voice note
  send  --root <path> --date <YYYY-MM-DD> [--no-voice] [--app <https url>]
                        deliver the finished night's morning report
  listen --root <path> [--date <YYYY-MM-DD>] [--key <public key>] [--app <https url>]
                        answer read-only questions; without --date use the newest summary`;

const PAIRING_TIMEOUT_MS = 5 * 60_000;
const TYPED_EARLIER_MS = 150;
const HELLO = "Lucubra will hand over here.";

type HiddenInput = NodeJS.ReadStream;

/**
 * Read one line with terminal echo disabled. A non-TTY is refused so a token
 * cannot be piped into the process by accident.
 */
export async function readHiddenLine(
  prompt: string,
  input: HiddenInput = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("telegram setup needs an interactive terminal on stdin");
  }
  return new Promise<string>((resolve, reject) => {
    const wasRaw = input.isRaw === true;
    const openedAt = Date.now();
    let escape: "none" | "start" | "sequence" = "none";
    let value = "";
    let done = false;

    const cleanup = () => {
      if (done) return;
      done = true;
      input.off("data", onData);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // Restoring the terminal is best effort after an error.
      }
      input.pause();
    };

    const finish = () => {
      cleanup();
      output.write("\n");
      resolve(value);
    };

    const cancel = () => {
      cleanup();
      output.write("\n");
      reject(new Error("telegram setup cancelled"));
    };

    const onData = (chunk: string | Buffer) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const typedEarlier = Date.now() - openedAt < TYPED_EARLIER_MS;
      for (const char of text) {
        if (char === "\u0003") {
          cancel();
          return;
        }
        // Keys pressed before the prompt appeared are not an answer to it.
        if (typedEarlier) continue;
        // Arrow keys and the like arrive as an escape sequence: drop all of it.
        if (char === "\u001b") {
          escape = "start";
          continue;
        }
        if (escape === "start") {
          escape = char === "[" || char === "O" ? "sequence" : "none";
          continue;
        }
        if (escape === "sequence") {
          if (char >= "@" && char <= "~") escape = "none";
          continue;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        if (char === "\u0004") {
          finish();
          return;
        }
        if (char < " " && char !== "\t") continue;
        value += char;
      }
    };

    output.write(prompt);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}

export type PairingClient = Pick<TelegramClient, "getUpdates">;

export interface PairingOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Wait for a private message that is exactly "/start <code>" or "<code>".
 * Every other sender and message is ignored without a reply.
 */
export async function waitForPairing(
  client: PairingClient,
  code: string,
  options: PairingOptions = {},
): Promise<TelegramChatId | null> {
  const deadline = Date.now() + (options.timeoutMs ?? PAIRING_TIMEOUT_MS);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let offset: number | undefined;

  while (Date.now() < deadline) {
    if (options.signal?.aborted) return null;
    const remaining = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    let updates: TelegramUpdate[] = [];
    try {
      updates = await client.getUpdates({
        ...(offset !== undefined ? { offset } : {}),
        timeout: Math.min(30, remaining),
        allowedUpdates: ["message"],
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch {
      if (options.signal?.aborted) return null;
      await sleep(Math.min(500, Math.max(0, deadline - Date.now())));
      continue;
    }

    for (const update of updates) {
      if (offset === undefined || update.update_id >= offset) offset = update.update_id + 1;
      const message = update.message;
      if (!message || !message.chat || message.chat.type !== "private" || typeof message.text !== "string") continue;
      const text = message.text.trim();
      if (text === `/start ${code}` || text === code) return message.chat.id;
    }
    if (updates.length === 0) await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
  }
  return null;
}

async function setupCommand(): Promise<number> {
  let token: string;
  try {
    token = (await readHiddenLine("Telegram bot token: ")).trim();
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  if (token === "") {
    console.error("telegram bot token is empty");
    return 2;
  }
  if (!isTelegramBotToken(token)) {
    console.error("that does not look like a bot token");
    return 2;
  }

  const client = createTelegram({ token });
  let username: string;
  try {
    const me = await client.getMe();
    if (!me.username) throw new Error("telegram getMe: the bot has no username");
    username = me.username;
    console.log(`Bot: @${username}`);
  } catch (error) {
    console.error(redactErrorText(error, [token]));
    return 1;
  }

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  console.log(`Pairing code: ${code}`);
  console.log(`In Telegram, not here: send "/start ${code}" to @${username} from the chat that should receive reports.`);
  const chatId = await waitForPairing(client, code);
  if (chatId === null) {
    console.error("telegram pairing timed out after 5 minutes");
    return 1;
  }

  writeTelegramCredentials({ token, chatId });
  try {
    await client.sendMessage(chatId, HELLO);
  } catch (error) {
    console.error(redactErrorText(error, [token]));
    return 1;
  }
  console.log(`Telegram paired. Credentials saved to ${telegramCredentialsPath()}`);
  return addVoiceKey({ token, chatId }, client);
}

/** Ask for the ElevenLabs key and keep it only after it has spoken once. */
async function addVoiceKey(credentials: TelegramCredentials, client: TelegramClient): Promise<number> {
  let key: string;
  try {
    key = (await readHiddenLine("ElevenLabs API key (empty to skip): ")).trim();
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  if (key === "") {
    console.log("No voice note. Add one later with: lucubra telegram setup --voice");
    return 0;
  }
  if (!isElevenLabsKey(key)) {
    console.error("that does not look like an ElevenLabs key; nothing was changed. Try: lucubra telegram setup --voice");
    return 2;
  }
  try {
    await client.sendVoice(credentials.chatId, await speak(HELLO, { apiKey: key }));
  } catch (error) {
    console.error(`${redactErrorText(error, [credentials.token, key])}; the key was not saved. Try: lucubra telegram setup --voice`);
    return 1;
  }
  writeTelegramCredentials({ token: credentials.token, chatId: credentials.chatId, elevenLabsKey: key });
  console.log("Voice note works. Key saved.");
  return 0;
}

async function voiceSetupCommand(): Promise<number> {
  let credentials: TelegramCredentials | null;
  try {
    credentials = readTelegramCredentials();
  } catch (error) {
    console.error(redactErrorText(error));
    return 1;
  }
  if (!credentials) {
    console.error(`no Telegram credentials at ${telegramCredentialsPath()}; run lucubra telegram setup`);
    return 1;
  }
  return addVoiceKey(credentials, createTelegram({ token: credentials.token }));
}

function newestSummaryDate(root: string): string | null {
  let names: string[];
  try {
    names = readdirSync(join(root, "runs"));
  } catch {
    return null;
  }
  const dates: string[] = [];
  for (const name of names) {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.summary\.json$/.exec(name);
    if (!match) continue;
    try {
      dates.push(nightLabel(match[1]!));
    } catch {
      // Ignore files that cannot be a night label.
    }
  }
  dates.sort((a, b) => b.localeCompare(a));
  return dates[0] ?? null;
}

function readRepoUrl(root: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(root, "lucubra.config.json"), "utf8")) as { repoUrl?: unknown };
    return typeof raw.repoUrl === "string" ? raw.repoUrl : undefined;
  } catch {
    return undefined;
  }
}

function fallbackSummary(date: string): NightSummary {
  return {
    date,
    baseSha: "",
    generatedAt: new Date(0).toISOString(),
    findings: [],
    skipped: [],
    treeHead: null,
    verify: { ok: false, failures: ["no summary"], warnings: [] },
    vexFile: "",
    vexctl: { ran: false, ok: false, detail: "" },
    grype: { ran: false, ok: false, detail: "", matches: [], suppressed: [] },
    budget: { capUsd: 0, spentUsd: 0 },
    tirion: "",
    fixes: [],
    sonarTaint: { ran: false, detail: "", verdicts: [] },
    beliefs: { path: "", ok: false, detail: "" },
  };
}

async function sendCommand(argv: string[]): Promise<number> {
  let values: { root?: string; date?: string; "no-voice"?: boolean; app?: string };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        root: { type: "string", default: "." },
        date: { type: "string" },
        "no-voice": { type: "boolean", default: false },
        app: { type: "string" },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  let appUrl: string | undefined;
  try {
    appUrl = parseHttpsApp(values.app);
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  if (!values.date) {
    console.error("telegram send needs --date <YYYY-MM-DD>");
    return 2;
  }
  let root: string;
  let date: string;
  try {
    root = confinePath(values.root!, "--root");
    date = nightLabel(values.date);
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }

  let config: ReturnType<typeof readTelegramCredentials>;
  try {
    config = readTelegramCredentials();
  } catch (error) {
    console.error(redactErrorText(error));
    return 1;
  }
  if (!config) {
    console.error(`no Telegram credentials at ${telegramCredentialsPath()}; run lucubra telegram setup`);
    return 1;
  }

  try {
    const result = await deliverReport(root, date, {
      credentials: config,
      voice: values["no-voice"] !== true,
      ...(appUrl ? { appUrl } : {}),
    });
    const voice = result.voiceMessageId ? `, voice message ${result.voiceMessageId}` : "";
    console.log(`telegram ${result.status}: message ${result.messageId}${voice}`);
    if (result.voiceError) {
      console.log(`telegram voice note failed: ${redactErrorText(result.voiceError, [config.token, config.elevenLabsKey ?? ""])}`);
    }
    return 0;
  } catch (error) {
    console.error(`telegram delivery failed: ${redactErrorText(error, [config.token, config.elevenLabsKey ?? ""])}`);
    return 1;
  }
}

function normalizeListenArgs(argv: string[]): string[] {
  const normalized = [...argv];
  for (let i = 0; i < normalized.length; i++) {
    if (normalized[i] === "--date" && (i + 1 === normalized.length || normalized[i + 1]!.startsWith("--"))) {
      normalized[i] = `--date=${nightDate()}`;
    }
  }
  return normalized;
}

async function listenCommand(argv: string[]): Promise<number> {
  let values: { root?: string; date?: string; key?: string; app?: string };
  try {
    ({ values } = parseArgs({
      args: normalizeListenArgs(argv),
      options: {
        root: { type: "string", default: "." },
        date: { type: "string" },
        key: { type: "string" },
        app: { type: "string" },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  let appUrl: string | undefined;
  try {
    appUrl = parseHttpsApp(values.app);
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }

  let root: string;
  let keyPath: string;
  let fixedDate: string | undefined;
  try {
    root = confinePath(values.root!, "--root");
    keyPath = values.key !== undefined ? confinePath(values.key, "--key") : join(root, "keys", "lucubra.pub");
    fixedDate = values.date !== undefined ? nightLabel(values.date) : undefined;
  } catch (error) {
    console.error(redactErrorText(error));
    return 2;
  }
  if (!existsSync(keyPath)) {
    console.error(`warning: no public key at ${keyPath}, so /verify cannot check the log; pass --key <path>`);
  }
  if (fixedDate && !existsSync(join(root, "runs", `${fixedDate}.summary.json`))) {
    console.error(`no summary for ${fixedDate} at runs/${fixedDate}.summary.json`);
    return 1;
  }

  let credentials: ReturnType<typeof readTelegramCredentials>;
  try {
    credentials = readTelegramCredentials();
  } catch (error) {
    console.error(redactErrorText(error));
    return 1;
  }
  if (!credentials) {
    console.error(`no Telegram credentials at ${telegramCredentialsPath()}; run lucubra telegram setup`);
    return 1;
  }

  const creds = credentials;
  let client: TelegramClient;
  try {
    client = createTelegram({ token: creds.token });
  } catch (error) {
    console.error(redactErrorText(error));
    return 1;
  }
  const repoUrl = readRepoUrl(root);
  const reportOptions = {
    ...(repoUrl ? { repoUrl } : {}),
    ...(appUrl ? { appUrl } : {}),
  };

  const current = () => {
    const date = fixedDate ?? newestSummaryDate(root);
    if (!date) return null;
    try {
      return { date, ...loadReportInputs(root, date) };
    } catch {
      return null;
    }
  };

  const verify = () => {
    try {
      return verifyLog(root, [loadPublicKey(readFileSync(keyPath, "utf8"))]);
    } catch (error) {
      console.error(`telegram /verify could not run: ${redactErrorText(error, [creds.token])}`);
      throw error;
    }
  };

  const answerCommand = (command: string) => {
    const loaded = current();
    const name = command.trim().replace(/^\//, "").split(/\s/)[0]?.toLowerCase() ?? "";
    if (!loaded && !["start", "help", "verify"].includes(name)) return ["No morning report is available yet."];
    const date = loaded?.date ?? fixedDate ?? "unknown";
    const summary = loaded?.summary ?? fallbackSummary(date);
    return answer(command, summary, loaded?.shift ?? null, verify, reportOptions);
  };

  const replyMarkup = (command: string) => {
    const name = command.trim().replace(/^\//, "").split(/\s/)[0]?.toLowerCase();
    if (name !== "report") return undefined;
    const loaded = current();
    return loaded ? reportKeyboard(loaded.summary, reportOptions, loaded.shift) : undefined;
  };

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (appUrl) {
    try {
      await client.setAppButton(creds.chatId, "Morning edition", appUrl);
    } catch (error) {
      console.error(`telegram menu button not set: ${redactErrorText(error, [creds.token])}`);
    }
  }
  try {
    console.log("lucubra telegram listening for the paired private chat");
    await listen({
      client,
      chatId: creds.chatId,
      answer: answerCommand,
      signal: controller.signal,
      replyMarkup,
      onError: (error) => console.error(`telegram listen: ${redactErrorText(error, [creds.token])}`),
    });
    return 0;
  } catch (error) {
    console.error(`telegram listen failed: ${redactErrorText(error, [creds.token])}`);
    return 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function telegramCommand(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand === undefined) {
    console.error(TELEGRAM_USAGE);
    return 2;
  }
  if (subcommand === "help" || subcommand === "--help") {
    console.log(TELEGRAM_USAGE);
    return 0;
  }
  if (subcommand === "setup") {
    let voiceOnly: boolean;
    try {
      const { values } = parseArgs({ args: rest, options: { voice: { type: "boolean", default: false } }, strict: true });
      voiceOnly = values.voice === true;
    } catch (error) {
      console.error(redactErrorText(error));
      return 2;
    }
    return voiceOnly ? voiceSetupCommand() : setupCommand();
  }
  if (subcommand === "send") return sendCommand(rest);
  if (subcommand === "listen") return listenCommand(rest);
  console.error(`unknown telegram subcommand: ${subcommand}\n${TELEGRAM_USAGE}`);
  return 2;
}