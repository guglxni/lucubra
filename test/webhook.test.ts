import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeWebhookSignature,
  createWebhookServer,
  MAX_WEBHOOK_BODY_BYTES,
  SONAR_HMAC_HEADER,
  verifyWebhookSignature,
  type OnAnalysis,
  type SonarAnalysis,
} from "../src/trigger/webhook.ts";

const SECRET = "test-secret";
const servers: Server[] = [];

function sonarPayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    serverUrl: "https://sonarcloud.io",
    taskId: "task-1",
    status: "SUCCESS",
    project: { key: "guglxni_lucubra-target", name: "lucubra-target" },
    branch: { name: "main", isMain: true },
    qualityGate: { name: "Sonar way", status: "OK", conditions: [] },
    ...overrides,
  });
}

async function listen(
  onAnalysis?: OnAnalysis,
  options: { secret?: string; host?: string; port?: number } = {},
): Promise<{ server: Server; calls: SonarAnalysis[]; url: string }> {
  const calls: SonarAnalysis[] = [];
  const server = createWebhookServer({
    secret: options.secret ?? SECRET,
    onAnalysis: onAnalysis ?? ((analysis) => void calls.push(analysis)),
    host: options.host,
    port: options.port,
  });
  servers.push(server);
  if (!server.listening) await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, calls, url: `http://127.0.0.1:${address.port}/webhooks/sonarqube` };
}

async function post(url: string, body: string | Buffer, signature?: string): Promise<number> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== undefined) headers[SONAR_HMAC_HEADER] = signature;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : new Uint8Array(body),
  });
  await response.arrayBuffer();
  return response.status;
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    if (!server.listening) continue;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

describe("verifyWebhookSignature", () => {
  const body = Buffer.from(sonarPayload(), "utf8");

  it("accepts the HMAC-SHA256 hex digest of the raw body", () => {
    const signature = computeWebhookSignature(SECRET, body);
    expect(signature).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyWebhookSignature(SECRET, body, signature)).toBe(true);
  });

  it("rejects a changed body", () => {
    const signature = computeWebhookSignature(SECRET, body);
    expect(verifyWebhookSignature(SECRET, Buffer.concat([body, Buffer.from(" ")]), signature)).toBe(false);
  });

  it("rejects missing, malformed and wrong-length signatures", () => {
    const signature = computeWebhookSignature(SECRET, body);
    expect(verifyWebhookSignature(SECRET, body, undefined)).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, "")).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, "not hex")).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, signature.slice(2))).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, `${signature}00`)).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, "0".repeat(64))).toBe(false);
    expect(verifyWebhookSignature("", body, signature)).toBe(false);
  });
});

describe("createWebhookServer", () => {
  it("binds to 127.0.0.1 by default", async () => {
    const { server } = await listen();
    expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
  });

  it("accepts a good signature, replies 202 and starts the analysis", async () => {
    const { calls, url } = await listen();
    const body = sonarPayload();
    expect(await post(url, body, computeWebhookSignature(SECRET, body))).toBe(202);
    expect(calls).toEqual([
      {
        projectKey: "guglxni_lucubra-target",
        taskId: "task-1",
        status: "SUCCESS",
        branch: "main",
        qualityGateStatus: "OK",
      },
    ]);
  });

  it("rejects a changed body with 401 and starts nothing", async () => {
    const { calls, url } = await listen();
    const signature = computeWebhookSignature(SECRET, sonarPayload());
    const changed = sonarPayload({ status: "FAILED" });
    expect(await post(url, changed, signature)).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects a missing signature with 401", async () => {
    const { calls, url } = await listen();
    expect(await post(url, sonarPayload())).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects an oversized body with 413", async () => {
    const { calls, url } = await listen();
    const body = Buffer.alloc(MAX_WEBHOOK_BODY_BYTES + 1, 0x61);
    expect(await post(url, body, computeWebhookSignature(SECRET, body))).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("replies 200 to a repeated taskId and runs the callback once", async () => {
    const { calls, url } = await listen();
    const body = sonarPayload();
    const signature = computeWebhookSignature(SECRET, body);
    expect(await post(url, body, signature)).toBe(202);
    expect(await post(url, body, signature)).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("rejects a payload that does not match the schema", async () => {
    const { calls, url } = await listen();
    const body = JSON.stringify({ taskId: "task-1" });
    expect(await post(url, body, computeWebhookSignature(SECRET, body))).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("accepts only POST /webhooks/sonarqube", async () => {
    const { url } = await listen();
    const base = url.slice(0, -"/webhooks/sonarqube".length);
    const getResponse = await fetch(url);
    expect(getResponse.status).toBe(405);
    expect(getResponse.headers.get("allow")).toBe("POST");
    const other = await fetch(`${base}/other`, { method: "POST", body: "{}" });
    expect(other.status).toBe(404);
  });

  it("refuses to start without a secret", () => {
    expect(() => createWebhookServer({ onAnalysis: () => {} })).toThrow(/secret/);
    expect(() => createWebhookServer({ secret: "", onAnalysis: () => {} })).toThrow(/secret/);
  });
});