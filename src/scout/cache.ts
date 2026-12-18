/** Small dated file cache under .cache/ for feeds that change daily. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type Fetcher = (url: string) => Promise<string>;

export const defaultFetcher: Fetcher = async (url) => {
  const res = await fetch(url, { headers: { accept: "application/json, text/csv, */*" } });
  if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
  return res.text();
};

/** Return today's cached copy, or fetch and cache it. `day` is YYYY-MM-DD. */
export async function cachedText(cacheDir: string, name: string, url: string, day: string, fetcher: Fetcher = defaultFetcher): Promise<string> {
  const file = join(cacheDir, `${name}-${day}`);
  if (existsSync(file)) return readFileSync(file, "utf8");
  const body = await fetcher(url);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return body;
}
