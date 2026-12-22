/**
 * Signed SonarQube Cloud webhook trigger (PLAN T-032, R-IN-4).
 *
 * SonarQube signs the raw request body with HMAC-SHA256 and sends the hex
 * digest in X-Sonar-Webhook-HMAC-SHA256. The signature is checked over the
 * raw bytes before any JSON parsing, and a taskId starts at most one run.
 *
 * The published Omega packages do not export createGatewayWebhookRegistry
 * (checked in node_modules/@future-agi/* on 22 Dec 2026), so this uses
 * node:crypto and node:http directly.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";

export const SONAR_WEBHOOK_PATH = "/webhooks/sonarqube";
export const SONAR_HMAC_HEADER = "x-sonar-webhook-hmac-sha256";
export const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/** The part of a SonarQube webhook payload that Lucubra acts on. */
export const SonarWebhookPayload = z.object({
  project: z.object({ key: z.string().min(1) }),
  taskId: z.string().min(1),
  status: z.string().min(1),
  branch: z.object({ name: z.string().min(1) }).nullish(),
  qualityGate: z.object({ status: z.string().min(1) }).nullish(),
});
export type SonarWebhookPayload = z.infer<typeof SonarWebhookPayload>;

/** Normalised analysis handed to the caller. */
export interface SonarAnalysis {
  projectKey: string;
  taskId: string;
  status: string;
  branch: string | null;
  qualityGateStatus: string | null;
}

export type OnAnalysis = (analysis: SonarAnalysis, payload: SonarWebhookPayload) => void | Promise<void>;

export interface WebhookServerOptions {
  /** Shared secret configured on the SonarQube webhook. Required. */
  secret?: string;
  /** Called once for each distinct taskId. */
  onAnalysis: OnAnalysis;
  /** Defaults to 127.0.0.1. */
  host?: string;
  /** Defaults to 0, an ephemeral port. Read the bound port from server.address(). */
  port?: number;
}

/**
 * HMAC-SHA256 of the raw body as lowercase hex, for a given secret.
 */
export function computeWebhookSignature(secret: string, rawBody: Uint8Array | string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Constant-time check of the X-Sonar-Webhook-HMAC-SHA256 value.
 *
 * Missing, non-hex, or wrong-length values return false. The comparison only
 * runs when both digests are 32 bytes, so timingSafeEqual never sees a length
 * mismatch.
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: Uint8Array | string,
  signature: string | string[] | null | undefined,
): boolean {
  if (typeof secret !== "string" || secret.length === 0) return false;
  if (typeof signature !== "string") return false;
  const hex = signature.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(hex, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Flatten the parsed payload into the fields a run needs. */
export function toSonarAnalysis(payload: SonarWebhookPayload): SonarAnalysis {
  return {
    projectKey: payload.project.key,
    taskId: payload.taskId,
    status: payload.status,
    branch: payload.branch?.name ?? null,
    qualityGateStatus: payload.qualityGate?.status ?? null,
  };
}

function reply(res: ServerResponse, status: number, message: string): void {
  if (res.writableEnded) return;
  const body = `${message}\n`;
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function requestPath(url: string | undefined): string | null {
  try {
    return new URL(url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
}

function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  secret: string,
  onAnalysis: OnAnalysis,
  seenTaskIds: Set<string>,
): void {
  if (requestPath(req.url) !== SONAR_WEBHOOK_PATH) {
    req.resume();
    reply(res, 404, "not found");
    return;
  }
  if (req.method !== "POST") {
    req.resume();
    res.setHeader("allow", "POST");
    reply(res, 405, "method not allowed");
    return;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;

  req.on("data", (chunk: Buffer) => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > MAX_WEBHOOK_BODY_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", () => {
    if (tooLarge) {
      reply(res, 413, "payload too large");
      return;
    }

    const rawBody = Buffer.concat(chunks);
    const signature = req.headers[SONAR_HMAC_HEADER];
    // Verify over the raw bytes before JSON.parse or Zod sees anything.
    if (!verifyWebhookSignature(secret, rawBody, signature)) {
      reply(res, 401, "invalid signature");
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString("utf8"));
    } catch {
      reply(res, 400, "invalid JSON");
      return;
    }

    const parsed = SonarWebhookPayload.safeParse(json);
    if (!parsed.success) {
      reply(res, 400, "invalid payload");
      return;
    }

    const analysis = toSonarAnalysis(parsed.data);
    if (seenTaskIds.has(analysis.taskId)) {
      reply(res, 200, "duplicate");
      return;
    }
    // Mark before calling so concurrent deliveries cannot start a second run.
    seenTaskIds.add(analysis.taskId);
    reply(res, 202, "accepted");

    try {
      const result = onAnalysis(analysis, parsed.data);
      if (result && typeof result.catch === "function") void result.catch(() => {});
    } catch {
      // A callback failure must not crash the listener or change the reply.
    }
  });

  req.on("error", () => {
    if (!res.writableEnded) reply(res, 400, "bad request");
  });
}

/**
 * Create and start the webhook listener. Throws before binding when the
 * secret is missing, so an unsigned trigger can never start.
 */
export function createWebhookServer(options: WebhookServerOptions): Server {
  if (!options || typeof options.secret !== "string" || options.secret.length === 0) {
    throw new Error("webhook server requires a non-empty secret");
  }
  if (typeof options.onAnalysis !== "function") {
    throw new Error("webhook server requires an onAnalysis callback");
  }

  const secret = options.secret;
  const onAnalysis = options.onAnalysis;
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const seenTaskIds = new Set<string>();

  const server = createServer((req, res) => {
    handleRequest(req, res, secret, onAnalysis, seenTaskIds);
  });
  server.listen(port, host);
  return server;
}

// Convenience aliases for callers that use the shorter names.
export const verifySignature = verifyWebhookSignature;
export const createSonarWebhookServer = createWebhookServer;