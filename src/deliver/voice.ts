/**
 * A short spoken handover and the ElevenLabs call that turns it into a voice
 * note. The script uses summary and shift facts only, and never includes an
 * advisory id or markup.
 */
import type { NightSummary } from "../night.ts";
import { needsItems, wrongItems } from "../report/morning.ts";
import type { ShiftFacts } from "../report/shift.ts";

/** "Sarah", a stock voice every plan can use. */
export const DEFAULT_ELEVENLABS_VOICE = "EXAVITQu4vr4xnSDxMaL";
/** Half the credits per character of eleven_v4, eleven_v3 and eleven_multilingual_v2. */
export const DEFAULT_ELEVENLABS_MODEL = "eleven_v4_turbo";
/** About 15 seconds of speech. The written report has the rest. */
export const VOICE_MAX_CHARS = 220;

const WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen", "twenty",
];

const KNOWN_STEPS = new Set([
  "scout", "enrich", "triage", "tracer", "probe", "refute", "sonar-taint",
  "sonar-gate", "tirion-refute", "record", "fix", "learn", "publish",
]);

export interface SpeakOptions {
  apiKey: string;
  voiceId?: string;
  modelId?: string;
  fetch?: SpeechFetch;
  timeoutMs?: number;
}

export interface SpeechHttpResponse {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SpeechFetch = (url: string, init?: RequestInit) => Promise<SpeechHttpResponse>;

function numberWord(n: number): string {
  return n >= 0 && n <= 20 ? WORDS[n]! : String(n);
}

function cap(text: string): string {
  return text === "" ? text : text[0]!.toUpperCase() + text.slice(1);
}

function stepName(step: string): string {
  return KNOWN_STEPS.has(step) ? step : "a step";
}

function worstThing(summary: NightSummary, shift: ShiftFacts | null, wrong: string[]): string {
  const failed = shift?.failedSteps ?? [];
  const stepFacts: string[] = [];
  for (const step of failed.slice(0, 3)) {
    stepFacts.push(`the ${stepName(step.step)} step failed ${numberWord(step.count)} ${step.count === 1 ? "time" : "times"}`);
  }
  if (failed.length === 0) {
    for (const line of wrong) {
      const match = /^Failed step (\S+) (\d+) times?:/.exec(line);
      if (!match) continue;
      const count = Number(match[2]);
      stepFacts.push(`the ${stepName(match[1]!)} step failed ${numberWord(count)} ${count === 1 ? "time" : "times"}`);
      if (stepFacts.length === 3) break;
    }
  }

  const facts: string[] = [];
  facts.push(...stepFacts);
  if (!summary.verify.ok) facts.push("the evidence log does not verify");
  if (stepFacts.length === 0 && (shift?.cyclesFailed ?? 0) > 0) facts.push("a cycle failed");
  if ((shift?.pullFailures ?? 0) > 0) facts.push("a pull failed");
  if ((shift?.fixFailures ?? 0) > 0) facts.push("an upgrade could not be completed");
  const refused = summary.fixes.filter((fix) => !fix.passed).length;
  if (refused > 0) facts.push(`${numberWord(refused)} ${refused === 1 ? "upgrade was" : "upgrades were"} refused`);
  if (facts.length === 0 && summary.sonarGate?.ran && summary.sonarGate.status !== "OK") {
    facts.push("the main quality gate is not green");
  }
  if (facts.length === 0 && summary.fixes.some((fix) => Array.isArray(fix.ladder) && fix.ladder.some((rung) => rung.rung === "gate" && !rung.pass))) {
    facts.push("a SonarQube branch gate failed");
  }
  if (facts.length > 0) return `The worst thing: ${facts.slice(0, 3).join(", and ")}.`;
  if (wrong.length > 0) {
    return `Nothing failed, but the report lists ${numberWord(wrong.length)} ${wrong.length === 1 ? "gap" : "gaps"}.`;
  }
  return "Nothing broke.";
}

/**
 * A summary, not a reading of the report: how many alerts, how many were noise,
 * what needs you, and the worst thing. At most VOICE_MAX_CHARS characters, cut
 * at a sentence, so a voice note stays short and cheap.
 */
export function voiceScript(
  summary: NightSummary,
  shift: ShiftFacts | null,
  wrong: string[] = wrongItems(summary, shift),
): string {
  // On a clean night the report's list holds one line that says so. It is not a gap.
  const gaps = wrong.filter((line) => !line.startsWith("Nothing broke"));
  const total = summary.findings.length;
  const noise = summary.findings.filter((finding) => finding.decision === "not_affected").length;
  const needs = needsItems(summary).length;
  const alerts = total === 0
    ? "No alerts came in."
    : `${cap(numberWord(total))} ${total === 1 ? "alert" : "alerts"} came in.`;
  const quiet = total === 0 ? "" : noise === 0 ? "None were noise." : `${cap(numberWord(noise))} ${noise === 1 ? "was" : "were"} noise.`;
  const ask = needs === 0
    ? "Nothing needs you."
    : `${cap(numberWord(needs))} ${needs === 1 ? "thing needs" : "things need"} you.`;

  // The worst thing comes before the reassuring counts when room runs out.
  const worst = worstThing(summary, shift, gaps);
  const full = [alerts, quiet, ask, worst].filter(Boolean).join(" ");
  if (full.length <= VOICE_MAX_CHARS) return full;
  const short = [ask, worst].join(" ");
  return short.length <= VOICE_MAX_CHARS ? short : `${ask} Several things went wrong. Read the report.`;
}

/** Shape only: letters, digits and _. It catches a slip before a request is made. */
export function isElevenLabsKey(key: string): boolean {
  return /^\w{30,}$/.test(key);
}

/** POST one script to ElevenLabs and return the audio bytes. */
export async function speak(text: string, options: SpeakOptions): Promise<Uint8Array> {
  const apiKey = options.apiKey;
  if (typeof apiKey !== "string" || apiKey === "") throw new Error("ElevenLabs: API key is empty");
  const fetchImpl = options.fetch ?? (globalThis.fetch as SpeechFetch);
  if (typeof fetchImpl !== "function") throw new Error("ElevenLabs: fetch is not available");
  const voiceId = options.voiceId ?? DEFAULT_ELEVENLABS_VOICE;
  const modelId = options.modelId ?? DEFAULT_ELEVENLABS_MODEL;
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=opus_48000_64`;

  let response: SpeechHttpResponse;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: modelId }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
    });
  } catch {
    throw new Error("ElevenLabs: speech request failed");
  }
  if (!response.ok) throw new Error(`ElevenLabs: speech failed with HTTP ${response.status}`);
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new Error("ElevenLabs: could not read the audio response");
  }
}