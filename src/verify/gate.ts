/**
 * Rung 8: SonarQube quality gate for the PR (Web API
 * api/qualitygates/project_status). Merging is a separate call so the gate
 * check never has side effects.
 */
import { z } from "zod";
import type { RungResult } from "../contracts.ts";
import { sha256Hex } from "./artifact.ts";

export const SONAR_CLOUD = "https://sonarcloud.io";

const GateResponse = z.object({
  projectStatus: z.object({
    status: z.enum(["OK", "WARN", "ERROR", "NONE"]),
    conditions: z
      .array(z.object({ status: z.string(), metricKey: z.string(), actualValue: z.string().optional(), errorThreshold: z.string().optional() }))
      .optional(),
  }),
});

export type GateFetch = (url: string, token: string) => Promise<string>;

export const defaultGateFetch: GateFetch = async (url, token) => {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`SonarQube returned ${res.status} for ${url}`);
  return res.text();
};

export function gateUrl(projectKey: string, pullRequest: number, base = SONAR_CLOUD): string {
  const q = new URLSearchParams({ projectKey, pullRequest: String(pullRequest) });
  return `${base}/api/qualitygates/project_status?${q}`;
}

export function gateFromResponse(raw: string): RungResult {
  const g = GateResponse.parse(JSON.parse(raw)).projectStatus;
  const failing = (g.conditions ?? []).filter((c) => c.status === "ERROR").map((c) => `${c.metricKey}=${c.actualValue ?? "?"} (limit ${c.errorThreshold ?? "?"})`);
  return {
    rung: "gate",
    pass: g.status === "OK",
    detail: g.status === "OK" ? "quality gate passed" : `quality gate ${g.status}${failing.length ? ": " + failing.join(", ") : ""}`,
    artifactSha256: sha256Hex(raw),
  };
}

export async function gateRung(projectKey: string, pullRequest: number, token: string, fetchText: GateFetch = defaultGateFetch, base = SONAR_CLOUD): Promise<RungResult> {
  return gateFromResponse(await fetchText(gateUrl(projectKey, pullRequest, base), token));
}

/** Arguments for `gh` to merge after a green gate. */
export function mergeArgs(owner: string, repo: string, pullNumber: number, sha: string): string[] {
  return ["api", "-X", "PUT", `repos/${owner}/${repo}/pulls/${pullNumber}/merge`, "-f", "merge_method=squash", "-f", `sha=${sha}`];
}
