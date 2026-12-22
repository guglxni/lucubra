/**
 * FIRST EPSS scores: the daily CSV (gzip handled by the caller) or the API JSON.
 * API: https://api.first.org/data/v1/epss?cve=<id>[,<id>...]
 */
import { z } from "zod";
import { parseHandOff } from "../contracts.ts";
import { byCodeUnit } from "../util/order.ts";
import { cachedText, type Fetcher } from "./cache.ts";

export const EPSS_API = "https://api.first.org/data/v1/epss";

export interface EpssScore {
  epss: number;
  percentile: number;
}

/** Parse the daily CSV: optional "#model_version..." line, then "cve,epss,percentile". */
export function parseEpssCsv(text: string): { scores: Map<string, EpssScore>; modelVersion: string | null; scoreDate: string | null } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  let modelVersion: string | null = null;
  let scoreDate: string | null = null;
  if (lines[0]?.startsWith("#")) {
    const meta = lines.shift()!.slice(1);
    for (const part of meta.split(",")) {
      const [k, v] = part.split(":");
      if (k === "model_version") modelVersion = v ?? null;
      if (k === "score_date") scoreDate = part.slice("score_date:".length);
    }
  }
  const header = lines.shift()?.split(",").map((h) => h.trim());
  if (!header || header[0] !== "cve" || header[1] !== "epss" || header[2] !== "percentile") {
    throw new Error(`unexpected EPSS CSV header: ${header?.join(",")}`);
  }
  const scores = new Map<string, EpssScore>();
  for (const line of lines) {
    const [cve, epss, pct] = line.split(",");
    const e = Number(epss);
    const p = Number(pct);
    if (!cve || !/^CVE-\d{4}-\d+$/.test(cve) || !(e >= 0 && e <= 1) || !(p >= 0 && p <= 1)) throw new Error(`bad EPSS row: ${line}`);
    scores.set(cve, { epss: e, percentile: p });
  }
  return { scores, modelVersion, scoreDate };
}

const EpssApi = z.object({
  status: z.string(),
  data: z.array(z.object({ cve: z.string(), epss: z.coerce.number().min(0).max(1), percentile: z.coerce.number().min(0).max(1) }).passthrough()),
});

export function parseEpssApi(raw: unknown): Map<string, EpssScore> {
  const body = parseHandOff(EpssApi, raw, "scout.epss");
  return new Map(body.data.map((d) => [d.cve, { epss: d.epss, percentile: d.percentile }]));
}

export async function loadEpssForCves(cves: string[], cacheDir: string, day: string, fetcher?: Fetcher): Promise<Map<string, EpssScore>> {
  const ids = [...new Set(cves.filter((c) => /^CVE-\d{4}-\d+$/.test(c)))].sort(byCodeUnit);
  if (ids.length === 0) return new Map();
  const url = `${EPSS_API}?cve=${ids.join(",")}`;
  const name = `epss-${Buffer.from(ids.join(",")).toString("base64url").slice(0, 40)}.json`;
  return parseEpssApi(JSON.parse(await cachedText(cacheDir, name, url, day, fetcher)));
}
