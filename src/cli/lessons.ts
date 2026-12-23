/**
 * `lucubra lessons`: the lessons carried from earlier nights, and the undo
 * handle for a dream cycle. Read-only apart from --undo-dream.
 */
import { parseArgs } from "node:util";
import type { MemoryRecord } from "@future-agi/omega-memory";
import { confinePath } from "../util/safe-path.ts";
import { openLessons, undoDream, type LessonRole } from "../memory/lessons.ts";

interface LessonRow {
  text: string;
  role: LessonRole;
  package?: string;
  advisory?: string;
  occurrences: number;
  expiresAt: string | null;
  expired: boolean;
}

function rowsFrom(records: MemoryRecord[], now: number): LessonRow[] {
  return records
    .filter((record) => record.agentId === "lucubra")
    .map((record) => {
      const metadata = record.metadata ?? {};
      const expiresAt = typeof metadata["expiresAt"] === "string" ? metadata["expiresAt"] : null;
      const occurrences = typeof metadata["operationalLessonOccurrences"] === "number"
        ? metadata["operationalLessonOccurrences"]
        : 1;
      const role: LessonRole = metadata["lessonRole"] === "challenger" ? "challenger" : "fixer";
      const pkg = typeof metadata["lessonPackage"] === "string" ? metadata["lessonPackage"] : undefined;
      const advisory = typeof metadata["lessonAdvisory"] === "string" ? metadata["lessonAdvisory"] : undefined;
      return {
        text: record.content,
        role,
        ...(pkg !== undefined ? { package: pkg } : {}),
        ...(advisory !== undefined ? { advisory } : {}),
        occurrences,
        expiresAt,
        expired: expiresAt !== null && Date.parse(expiresAt) <= now,
      };
    })
    .sort((a, b) => (b.expiresAt ?? "").localeCompare(a.expiresAt ?? "") || a.text.localeCompare(b.text));
}

export async function lessonsCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", default: "." },
      json: { type: "boolean", default: false },
      "undo-dream": { type: "string" },
    },
    strict: true,
  });
  let root: string;
  try {
    root = confinePath(values.root!, "--root");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }

  const now = new Date();
  const opened = openLessons(root, now);
  if (opened.note !== null) console.error(opened.note);

  if (values["undo-dream"] !== undefined) {
    try {
      const result = await undoDream(root, opened.store, values["undo-dream"], now);
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(
          `dream ${result.dreamId}: restored=${result.restored} byteExact=${result.byteExact} records=${result.restoredRecordCount}`,
        );
      }
      return result.restored ? 0 : 1;
    } catch (e) {
      console.error(`undo dream failed: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  const rows = rowsFrom(await opened.store.list("agent"), now.getTime());
  if (values.json) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    console.log("no lessons yet");
    return 0;
  }
  for (const row of rows) {
    const expires = row.expiresAt ?? "no expiry";
    const seen = `${row.occurrences} time${row.occurrences === 1 ? "" : "s"}`;
    const where = row.package !== undefined ? `${row.role} ${row.package}` : `${row.role} (general)`;
    console.log(`${where}: ${row.text} (seen ${seen}, expires ${expires}${row.expired ? ", expired" : ""})`);
  }
  return 0;
}