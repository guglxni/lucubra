/**
 * CISA Known Exploited Vulnerabilities catalog (JSON feed).
 */
import { z } from "zod";
import { parseHandOff } from "../contracts.ts";
import { cachedText, type Fetcher } from "./cache.ts";

export const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";

const KevFeed = z
  .object({
    catalogVersion: z.string().optional(),
    vulnerabilities: z.array(
      z
        .object({
          cveID: z.string().regex(/^CVE-\d{4}-\d+$/),
          dateAdded: z.string(),
          knownRansomwareCampaignUse: z.string().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export interface KevEntry {
  dateAdded: string;
  ransomware: boolean;
}

export function parseKev(raw: unknown): Map<string, KevEntry> {
  const feed = parseHandOff(KevFeed, raw, "scout.kev");
  return new Map(feed.vulnerabilities.map((v) => [v.cveID, { dateAdded: v.dateAdded, ransomware: v.knownRansomwareCampaignUse === "Known" }]));
}

export async function loadKev(cacheDir: string, day: string, fetcher?: Fetcher): Promise<Map<string, KevEntry>> {
  return parseKev(JSON.parse(await cachedText(cacheDir, "kev.json", KEV_URL, day, fetcher)));
}
