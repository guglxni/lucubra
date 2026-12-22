/**
 * SonarQube Cloud issue intake (PLAN T-034, R-IN-2).
 *
 * Reads api/issues/search for one project and branch, pages through every
 * result, and maps the issues to Finding[]. A bad response fails the step:
 * an error is never returned as an empty issue list.
 */
import { z } from "zod";
import { canonicalJson } from "../audit/canonical.ts";
import { Finding, parseHandOff } from "../contracts.ts";
import { sha256Hex } from "../verify/artifact.ts";

export const SONAR_API_BASE = "https://sonarcloud.io";

export type SonarFetch = (url: string, token?: string) => Promise<string>;

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function redact(text: string, token?: string): string {
  return token ? text.split(token).join("[redacted]") : text;
}

/** Same Bearer style as the gate rung, and only when a token is configured. */
export const defaultSonarFetch: SonarFetch = async (url, token) => {
  const t = token?.trim();
  const res = await fetch(url, t ? { headers: { authorization: `Bearer ${t}` } } : {});
  if (!res.ok) throw new Error(`SonarQube returned ${res.status} for ${url}`);
  return res.text();
};

const TextRange = z
  .object({
    startLine: z.number().int().nonnegative(),
    endLine: z.number().int().nonnegative().optional(),
    startOffset: z.number().int().nonnegative().optional(),
    endOffset: z.number().int().nonnegative().optional(),
  })
  .passthrough();

const SonarIssue = z
  .object({
    key: z.string().min(1),
    rule: z.string().min(1),
    severity: z.string().min(1).optional(),
    component: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    line: z.number().int().nonnegative().optional(),
    textRange: TextRange.optional(),
    status: z.string().optional(),
    message: z.string().optional(),
    type: z.string().optional(),
  })
  .passthrough();

const SonarComponent = z
  .object({
    key: z.string().min(1),
    path: z.string().optional(),
  })
  .passthrough();

const SonarIssuesPage = z
  .object({
    paging: z
      .object({
        pageIndex: z.number().int().positive().optional(),
        pageSize: z.number().int().positive().optional(),
        total: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
    total: z.number().int().nonnegative().optional(),
    p: z.number().int().positive().optional(),
    ps: z.number().int().positive().optional(),
    issues: z.array(SonarIssue),
    components: z.array(SonarComponent).optional(),
    errors: z.array(z.object({ msg: z.string() }).passthrough()).optional(),
  })
  .passthrough();

export type SonarIssue = z.infer<typeof SonarIssue>;
export type SonarComponent = z.infer<typeof SonarComponent>;
export type SonarIssuesPage = z.infer<typeof SonarIssuesPage>;

const ErrorEnvelope = z
  .object({ errors: z.array(z.object({ msg: z.string() }).passthrough()).min(1) })
  .passthrough();

/** Parse one api/issues/search page, or fail with the shape that was wrong. */
export function parseIssuesPage(raw: unknown): SonarIssuesPage {
  const envelope = ErrorEnvelope.safeParse(raw);
  if (envelope.success) {
    throw new Error(`SonarQube issues request failed: ${envelope.data.errors.map((e) => e.msg).join("; ")}`);
  }
  const parsed = SonarIssuesPage.safeParse(raw);
  if (!parsed.success) {
    const summary = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`SonarQube issues response is not api/issues/search JSON: ${summary}`);
  }
  if (parsed.data.errors?.length) {
    throw new Error(`SonarQube issues request failed: ${parsed.data.errors.map((e) => e.msg).join("; ")}`);
  }
  return parsed.data;
}

/**
 * Open means unresolved. `resolved=false` includes OPEN, REOPENED and CONFIRMED,
 * which is what SonarQube calls open issues in the UI.
 */
export function issuesUrl(projectKey: string, branch: string | undefined, page: number, pageSize: number, base = SONAR_API_BASE): string {
  const q = new URLSearchParams({
    componentKeys: projectKey,
    resolved: "false",
    p: String(page),
    ps: String(pageSize),
  });
  if (branch) q.set("branch", branch);
  return `${base}/api/issues/search?${q}`;
}

/** File path relative to the project, from the components list or the component key. */
export function issueFile(issue: SonarIssue, projectKey: string, components: ReadonlyMap<string, string> = new Map()): string | undefined {
  if (!issue.component) return undefined;
  const fromComponents = components.get(issue.component);
  if (fromComponents) return fromComponents;
  const prefix = `${projectKey}:`;
  if (issue.component.startsWith(prefix)) return issue.component.slice(prefix.length);
  return undefined;
}

export function issueLines(issue: SonarIssue): [number, number] | undefined {
  if (issue.textRange) return [issue.textRange.startLine, issue.textRange.endLine ?? issue.textRange.startLine];
  if (issue.line !== undefined) return [issue.line, issue.line];
  return undefined;
}

export function mapIssuesToFindings(
  issues: readonly SonarIssue[],
  projectKey: string,
  components: ReadonlyMap<string, string> = new Map(),
): Finding[] {
  return issues.map((issue, index) => {
    const file = issueFile(issue, projectKey, components);
    const lines = issueLines(issue);
    return parseHandOff(
      Finding,
      {
        source: "sonarqube",
        id: issue.key,
        rule: issue.rule,
        severity: issue.severity ?? "UNKNOWN",
        ...(file !== undefined ? { file } : {}),
        ...(lines !== undefined ? { lines } : {}),
      },
      `scout.sonar.issues[${index}]`,
    );
  });
}

export interface FetchOpenIssuesOptions {
  projectKey: string;
  branch?: string;
  token?: string;
  fetchText?: SonarFetch;
  base?: string;
  pageSize?: number;
  maxPages?: number;
}

export interface SonarIssuesResult {
  issues: SonarIssue[];
  findings: Finding[];
  /** sha256 of the canonical JSON of every raw page, in order. */
  responseSha256: string;
  pages: number;
}

export async function fetchOpenIssues(opts: FetchOpenIssuesOptions): Promise<SonarIssuesResult> {
  const pageSize = opts.pageSize ?? 500;
  const maxPages = opts.maxPages ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) throw new Error(`bad SonarQube page size: ${pageSize}`);
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error(`bad SonarQube page limit: ${maxPages}`);
  const fetchText = opts.fetchText ?? defaultSonarFetch;
  const issues: SonarIssue[] = [];
  const components = new Map<string, string>();
  const rawPages: unknown[] = [];
  let total: number | undefined;

  for (let page = 1; page <= maxPages; page++) {
    const url = issuesUrl(opts.projectKey, opts.branch, page, pageSize, opts.base);
    let text: string;
    try {
      text = await fetchText(url, opts.token);
    } catch (e) {
      throw new Error(`SonarQube issues request failed for ${url}: ${redact(errorMessage(e), opts.token)}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`SonarQube returned invalid JSON for ${url}: ${redact(errorMessage(e), opts.token)}`);
    }
    let parsed: SonarIssuesPage;
    try {
      parsed = parseIssuesPage(raw);
    } catch (e) {
      throw new Error(redact(errorMessage(e), opts.token));
    }
    rawPages.push(raw);
    for (const c of parsed.components ?? []) if (c.path !== undefined) components.set(c.key, c.path);
    issues.push(...parsed.issues);

    const pageTotal = parsed.paging?.total ?? parsed.total;
    if (pageTotal !== undefined) total = pageTotal;
    if (total !== undefined) {
      if (issues.length >= total) break;
      if (parsed.issues.length === 0) {
        throw new Error(`SonarQube paging stopped early: received ${issues.length} of ${total} issues`);
      }
    } else if (parsed.issues.length < pageSize) {
      break;
    }
    if (parsed.issues.length === 0) break;
  }

  if (total !== undefined && issues.length < total) {
    throw new Error(`SonarQube paging exceeded ${maxPages} pages: received ${issues.length} of ${total} issues`);
  }

  return {
    issues,
    findings: mapIssuesToFindings(issues, opts.projectKey, components),
    responseSha256: sha256Hex(canonicalJson(rawPages)),
    pages: rawPages.length,
  };
}