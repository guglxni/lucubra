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

type GateStatus = z.infer<typeof GateResponse>["projectStatus"];

/** Token is optional: public SonarQube projects answer without authentication. */
export type GateFetch = (url: string, token?: string) => Promise<string>;

export const defaultGateFetch: GateFetch = async (url, token) => {
  const t = token?.trim();
  const res = await fetch(url, t ? { headers: { authorization: `Bearer ${t}` } } : {});
  if (!res.ok) throw new Error(`SonarQube returned ${res.status} for ${url}`);
  return res.text();
};

export function gateUrl(projectKey: string, pullRequest: number, base = SONAR_CLOUD): string {
  const q = new URLSearchParams({ projectKey, pullRequest: String(pullRequest) });
  return `${base}/api/qualitygates/project_status?${q}`;
}

export function branchGateUrl(projectKey: string, branch: string, base = SONAR_CLOUD): string {
  const q = new URLSearchParams({ projectKey, branch });
  return `${base}/api/qualitygates/project_status?${q}`;
}

function parseGate(raw: string): GateStatus {
  return GateResponse.parse(JSON.parse(raw)).projectStatus;
}

export function gateStatusFromResponse(raw: string): GateStatus["status"] {
  return parseGate(raw).status;
}

export function gateFromResponse(raw: string): RungResult {
  const g = parseGate(raw);
  const failing = (g.conditions ?? []).filter((c) => c.status === "ERROR").map((c) => `${c.metricKey}=${c.actualValue ?? "?"} (limit ${c.errorThreshold ?? "?"})`);
  return {
    rung: "gate",
    pass: g.status === "OK",
    detail: g.status === "OK" ? "quality gate passed" : `quality gate ${g.status}${failing.length ? ": " + failing.join(", ") : ""}`,
    artifactSha256: sha256Hex(raw),
  };
}

export async function gateRung(projectKey: string, pullRequest: number, token?: string, fetchText: GateFetch = defaultGateFetch, base = SONAR_CLOUD): Promise<RungResult> {
  return gateFromResponse(await fetchText(gateUrl(projectKey, pullRequest, base), token));
}

/** Quality gate for a branch, used by the night's sonar-gate step. */
export async function gateRungForBranch(projectKey: string, branch: string, token?: string, fetchText: GateFetch = defaultGateFetch, base = SONAR_CLOUD): Promise<RungResult> {
  return gateFromResponse(await fetchText(branchGateUrl(projectKey, branch, base), token));
}

/** Alias used in prose: the branch gate rung. */
export const branchGateRung = gateRungForBranch;

/** Arguments for `gh` to merge after a green gate. */
export function mergeArgs(owner: string, repo: string, pullNumber: number, sha: string): string[] {
  return ["api", "-X", "PUT", `repos/${owner}/${repo}/pulls/${pullNumber}/merge`, "-f", "merge_method=squash", "-f", `sha=${sha}`];
}