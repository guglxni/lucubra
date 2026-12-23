/**
 * Hand-off contracts between Lucubra steps (DESIGN section 2).
 *
 * Every value that moves from one step to the next is parsed with one of these
 * schemas. A parse failure fails the step; it never passes through.
 */
import { z } from "zod";

export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/, "expected a lowercase hex sha256");
export const IdemKey = z.string().regex(/^lc:[^:]+:[a-f0-9]{7,40}$/, "expected lc:<id>:<baseSha>");

export const Finding = z.object({
  source: z.enum(["osv", "sonarqube"]),
  /** GHSA-..., CVE-..., or a SonarQube issue key. */
  id: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  /** SonarQube rule key or CWE. */
  rule: z.string().optional(),
  severity: z.string(),
  package: z
    .object({ ecosystem: z.literal("npm"), name: z.string().min(1), version: z.string().min(1) })
    .optional(),
  fixedVersion: z.string().nullable().optional(),
  /** For example ["lodash.template"]. */
  vulnerableSymbols: z.array(z.string()).default([]),
  file: z.string().optional(),
  lines: z
    .tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])
    .refine(([a, b]) => a <= b, "line range must be ascending")
    .optional(),
  kev: z.boolean().default(false),
  epss: z.number().min(0).max(1).nullable().default(null),
});

export const OracleKind = z.enum(["static_analysis", "execution", "model_judge", "external", "human_review"]);

export const OracleName = z.enum(["jelly", "depcruise", "probe", "sonar_taint", "refuter", "tirion_refuter", "fastpath"]);

export const OracleVerdict = z.object({
  oracle: OracleName,
  kind: OracleKind,
  verdict: z.enum(["reachable", "not_reachable", "unknown"]),
  /** Path or sha256 of the artifact that backs the verdict. */
  evidenceRef: z.string().min(1),
  detail: z.string(),
  observedAt: z.iso.datetime({ offset: true }),
  baseSha: z.string().regex(/^[a-f0-9]{7,40}$/),
});

export const TriageDecision = z.object({
  findingId: z.string().min(1),
  action: z.enum(["fastpath", "assess", "fix", "queue-for-approval", "skip"]),
  score: z.number().finite(),
  reasons: z.array(z.string()),
  lessonIds: z.array(z.string()).default([]),
  idempotencyKey: IdemKey,
});

export const FixResult = z.object({
  idempotencyKey: IdemKey,
  branch: z.string().regex(/^lc\/[^/]+\/[a-f0-9]{7}$/, "expected lc/<id>/<baseSha7>"),
  tirionSessionId: z.string().min(1),
  outcome: z.string(),
  exitCode: z.number().int(),
  usd: z.number().nonnegative(),
  diffSha256: Sha256,
});

export const RungName = z.enum([
  "diff_policy",
  "repro",
  "suite",
  "coverage",
  "mutation",
  "kill_survivors",
  "critic",
  "gate",
]);

export const RungResult = z.object({
  rung: RungName,
  pass: z.boolean(),
  detail: z.string(),
  artifactSha256: Sha256.optional(),
});

export const VexStatus = z.enum(["not_affected", "affected", "fixed", "under_investigation"]);

export const VexJustification = z.enum([
  "component_not_present",
  "vulnerable_code_not_present",
  "vulnerable_code_not_in_execute_path",
  "vulnerable_code_cannot_be_controlled_by_adversary",
  "inline_mitigations_already_exist",
]);

/** One entry in a package-lock v2/v3 "packages" map. */
export const PackageLockEntry = z
  .object({
    version: z.string().optional(),
    dev: z.boolean().optional(),
    devOptional: z.boolean().optional(),
    optional: z.boolean().optional(),
    link: z.boolean().optional(),
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
    optionalDependencies: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export interface PackageLockDependency {
  version?: string;
  dev?: boolean;
  dependencies?: Record<string, PackageLockDependency>;
}

/** Lockfile v1 nested dependencies, also accepted so an old lock fails closed rather than being misread. */
export const PackageLockDependency: z.ZodType<PackageLockDependency> = z.lazy(() =>
  z
    .object({
      version: z.string().optional(),
      dev: z.boolean().optional(),
      dependencies: z.record(z.string(), PackageLockDependency).optional(),
    })
    .passthrough(),
);

/**
 * The parsed package-lock.json input to the fixed planner. A missing or
 * unreadable lock is passed as null or undefined and never plans a fix.
 */
export const PackageLock = z
  .object({
    lockfileVersion: z.number().int().optional(),
    packages: z.record(z.string(), PackageLockEntry).optional(),
    dependencies: z.record(z.string(), PackageLockDependency).optional(),
  })
  .passthrough()
  .refine((lock) => lock.packages !== undefined || lock.dependencies !== undefined, {
    message: "lock file has neither packages nor dependencies",
  });

/** One piece of non-oracle evidence behind a fixed assessment. */
export const FixedEvidence = z.object({
  kind: z.enum(["scan", "lockfile"]),
  ref: z.string().min(1),
  observedAt: z.iso.datetime({ offset: true }),
  detail: z.string().min(1),
});

/**
 * A planned change from an old "affected" answer to "fixed". It is the
 * hand-off between the fixed planner and the record step.
 */
export const FixedPlan = z.object({
  kind: z.literal("assessment"),
  decision: z.literal("fixed"),
  supersedes: z.string().min(1),
  statementId: z.string().min(1),
  finding: Finding,
  reason: z.string().min(1),
  evidence: z.array(FixedEvidence).min(1),
  withdrawal: z.object({
    kind: z.literal("withdrawal"),
    statementId: z.string().min(1),
    finding: Finding,
    decision: z.literal("withdrawn"),
    supersedes: z.string().min(1),
    replacedBy: z.string().min(1),
    reason: z.string().min(1),
  }),
});

export type Finding = z.infer<typeof Finding>;
export type PackageLockEntry = z.infer<typeof PackageLockEntry>;
export type PackageLock = z.infer<typeof PackageLock>;
export type FixedEvidence = z.infer<typeof FixedEvidence>;
export type FixedPlan = z.infer<typeof FixedPlan>;
export type OracleKind = z.infer<typeof OracleKind>;
export type OracleName = z.infer<typeof OracleName>;
export type OracleVerdict = z.infer<typeof OracleVerdict>;
export type TriageDecision = z.infer<typeof TriageDecision>;
export type FixResult = z.infer<typeof FixResult>;
export type RungName = z.infer<typeof RungName>;
export type RungResult = z.infer<typeof RungResult>;
export type VexStatus = z.infer<typeof VexStatus>;
export type VexJustification = z.infer<typeof VexJustification>;

/** Telegram Bot API values used by the morning delivery and the read-only bot. */
export const TelegramChatId = z.union([z.number().int(), z.string().min(1)]);

export const TelegramUser = z
  .object({
    id: z.number().int(),
    username: z.string().optional(),
  })
  .passthrough();

export const TelegramChat = z
  .object({
    id: z.number().int(),
    type: z.string().optional(),
  })
  .passthrough();

export const TelegramMessage = z
  .object({
    message_id: z.number().int(),
    chat: TelegramChat.optional(),
    from: TelegramUser.optional(),
    text: z.string().optional(),
  })
  .passthrough();

export const TelegramCallbackQuery = z
  .object({
    id: z.string().min(1),
    from: TelegramUser.optional(),
    message: TelegramMessage.optional(),
    data: z.string().optional(),
  })
  .passthrough();

export const TelegramUpdate = z
  .object({
    update_id: z.number().int(),
    message: TelegramMessage.optional(),
    callback_query: TelegramCallbackQuery.optional(),
  })
  .passthrough();

export const TelegramUpdateList = z.array(TelegramUpdate);

export const TelegramInlineKeyboardButton = z.union([
  z.object({ text: z.string().min(1), callback_data: z.string().min(1).max(64) }).passthrough(),
  z.object({ text: z.string().min(1), url: z.string().min(1) }).passthrough(),
  z.object({ text: z.string().min(1), web_app: z.object({ url: z.url() }).passthrough() }).passthrough(),
]);

export const TelegramInlineKeyboardMarkup = z
  .object({ inline_keyboard: z.array(z.array(TelegramInlineKeyboardButton)) })
  .passthrough();

export const TelegramResponseParameters = z
  .object({
    retry_after: z.number().nonnegative().optional(),
  })
  .passthrough();

/** The common Bot API envelope. Method results are parsed by the schemas below. */
export const TelegramApiEnvelope = z
  .object({
    ok: z.boolean(),
    result: z.unknown().optional(),
    description: z.string().optional(),
    parameters: TelegramResponseParameters.optional(),
  })
  .passthrough();

export const TelegramEditResult = z.union([TelegramMessage, z.literal(true)]);
export const TelegramOk = z.literal(true);

export const TelegramCredentials = z.object({
  token: z.string().min(1),
  chatId: TelegramChatId,
  elevenLabsKey: z.string().min(1).optional(),
});

export const TelegramDeliveryState = z.object({
  chatId: TelegramChatId,
  messageId: z.number().int().positive(),
  sha256: Sha256,
  voiceMessageId: z.number().int().positive().optional(),
});

export type TelegramChatId = z.infer<typeof TelegramChatId>;
export type TelegramUser = z.infer<typeof TelegramUser>;
export type TelegramChat = z.infer<typeof TelegramChat>;
export type TelegramMessage = z.infer<typeof TelegramMessage>;
export type TelegramCallbackQuery = z.infer<typeof TelegramCallbackQuery>;
export type TelegramUpdate = z.infer<typeof TelegramUpdate>;
export type TelegramInlineKeyboardMarkup = z.infer<typeof TelegramInlineKeyboardMarkup>;
export type TelegramCredentials = z.infer<typeof TelegramCredentials>;
export type TelegramDeliveryState = z.infer<typeof TelegramDeliveryState>;

/** Raised when a hand-off between steps fails its contract. */
export class ContractError extends Error {
  readonly step: string;
  readonly issues: z.core.$ZodIssue[];

  constructor(step: string, issues: z.core.$ZodIssue[]) {
    const summary = issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    super(`contract failed at ${step}: ${summary}`);
    this.name = "ContractError";
    this.step = step;
    this.issues = issues;
  }
}

/** Parse a hand-off value or throw a ContractError naming the step. */
export function parseHandOff<S extends z.ZodType>(schema: S, value: unknown, step: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ContractError(step, result.error.issues);
  return result.data;
}

/** Build the idempotency key for one advisory at one base commit. */
export function idempotencyKey(findingId: string, baseSha: string): string {
  return IdemKey.parse(`lc:${findingId}:${baseSha}`);
}

/** Build the fix branch name for one advisory at one base commit. */
export function fixBranch(findingId: string, baseSha: string): string {
  if (!/^[a-f0-9]{7,40}$/.test(baseSha)) throw new Error(`bad base sha: ${baseSha}`);
  return `lc/${findingId}/${baseSha.slice(0, 7)}`;
}
