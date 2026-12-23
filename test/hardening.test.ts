import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { nightCommand, plugTestCommand, reportCommand } from "../src/cli/commands.ts";
import { DURABLE_STEP_IDS, RunLog, runNight, type NightDeps, type NightSummary } from "../src/night.ts";
import { fileInTarget, maskNonCode, namedPairs, packageBindings } from "../src/oracle/sonar-taint.ts";
import { refuteStatic } from "../src/oracle/refuter.ts";
import { sourceLiterals } from "../src/probe/generate.ts";
import { writeReport } from "../src/report/morning.ts";
import { nightLabel } from "../src/util/label.ts";
import { byCodeUnit } from "../src/util/order.ts";

const temp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function timed(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe("nightLabel", () => {
  it("accepts date-like and named labels", () => {
    for (const value of ["2026-12-22", "test", "webhook-2026-12-22", "A", "a_b-9", `0${"x".repeat(63)}`]) {
      expect(nightLabel(value)).toBe(value);
    }
  });

  it("rejects path separators, dots and empty values with a quoted message", () => {
    for (const value of ["../x", "a/b", "", "a.b", "-x", "_x", "a".repeat(65)]) {
      expect(() => nightLabel(value)).toThrow(JSON.stringify(value));
      expect(() => nightLabel(value)).toThrow(/must match/);
    }
  });
});

describe("byCodeUnit", () => {
  it("gives exactly the default order on mixed case, digits and non-ASCII strings", () => {
    const values = ["b", "A", "a", "B", "10", "2", "1", "0", "é", "e", "ß", "中", "z", "Z", "_", "-", "ä", "Ä", "😀", ""];
    expect([...values].sort(byCodeUnit)).toEqual([...values].sort());
    for (const a of values) {
      for (const b of values) {
        expect(Math.sign(byCodeUnit(a, b))).toBe(Math.sign(a < b ? -1 : a > b ? 1 : 0));
      }
    }
  });
});

describe("night label boundaries", () => {
  it("RunLog refuses a bad label before creating runs/", () => {
    const root = temp("lc-label-log-");
    expect(() => new RunLog(root, "../x", () => new Date())).toThrow(JSON.stringify("../x"));
    expect(existsSync(join(root, "runs"))).toBe(false);
  });

  it("writeReport refuses a bad date before creating report/", () => {
    const root = temp("lc-label-report-");
    const bad = { date: "../x" } as NightSummary;
    expect(() => writeReport(root, bad)).toThrow(JSON.stringify("../x"));
    expect(existsSync(join(root, "report"))).toBe(false);
  });

  it("runNight refuses a bad date before opening the run store", async () => {
    const root = temp("lc-label-night-");
    await expect(runNight({ root } as unknown as NightDeps, { date: "../x", hours: 0, intervalMin: 30 })).rejects.toThrow(JSON.stringify("../x"));
    expect(existsSync(join(root, ".omega"))).toBe(false);
  });

  it("CLI commands print the message and return 2 for a bad date", async () => {
    const root = temp("lc-label-cli-");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await nightCommand(["--root", root, "--date", "../x"])).toBe(2);
      expect(reportCommand(["--root", root, "--date", "../x"])).toBe(2);
      expect(await plugTestCommand(["--root", root, "--date", "../x"])).toBe(2);
      expect(error).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify("../x")));
    } finally {
      error.mockRestore();
    }
  });

  it("plug-test rejects an unknown step before spawning", async () => {
    const root = temp("lc-step-cli-");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await plugTestCommand(["--root", root, "--step", "not-a-step"])).toBe(2);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("record"));
    } finally {
      error.mockRestore();
    }
  });

  it("exports every durable step id", () => {
    expect(DURABLE_STEP_IDS).toEqual([
      "scout",
      "enrich",
      "triage",
      "tracer",
      "probe",
      "refute",
      "sonar-taint",
      "sonar-gate",
      "tirion-refute",
      "record",
      "fix",
      "learn", "publish",
    ]);
  });
});

describe("refuter import parsing", () => {
  const scan = (code: string): string[] => {
    const dir = temp("lc-ref-parse-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.ts"), code);
    return refuteStatic(dir, ["src"], "lodash", ["template"]).hits.map((h) => h.why);
  };

  it("keeps multi-line, default plus named, alias, import type and semicolon-free behaviour", () => {
    expect(scan('import def, { template as t } from "lodash";')).toContain("imports template from lodash");
    expect(scan('import {\n  template as t,\n} from "lodash"\n')).toContain("imports template from lodash");
    expect(scan('const { template: t } = require("lodash");')).toContain("imports template from lodash");
    expect(scan('import type { template } from "lodash";')).toEqual([]);
    expect(scan('import def, { other } from "lodash"')).toEqual([]);
  });

  it("handles 200,000 character hostile import and require text in under 2 seconds", () => {
    const dir = temp("lc-ref-hostile-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.ts"), "import {".repeat(25_000));
    writeFileSync(join(dir, "src", "b.ts"), "const {".repeat(28_572));
    let hits: unknown[] = [];
    const elapsed = timed(() => {
      hits = refuteStatic(dir, ["src"], "lodash", ["template"]).hits;
    });
    expect(elapsed).toBeLessThan(2000);
    expect(hits).toEqual([]);
  });
});

describe("sonar-taint parsing", () => {
  it("strips a default value in named pairs", () => {
    expect(namedPairs("a as b = fallback, c", "as")).toEqual([["a", "b"], ["c", "c"]]);
    expect(namedPairs("template: t = fallback", ":")).toEqual([["template", "t"]]);
  });

  it("finds bindings in multi-line, import type, default plus named, alias and semicolon-free source", () => {
    const multi = 'import def, {\n  template as t,\n} from "lodash"\n';
    const bindings = packageBindings(multi, maskNonCode(multi), "lodash");
    expect(bindings.named.get("t")).toBe("template");
    expect(bindings.values.has("def")).toBe(true);

    const typeOnly = 'import type { template } from "lodash";';
    expect(packageBindings(typeOnly, maskNonCode(typeOnly), "lodash").named.size).toBe(0);

    const semicolonFree = 'import { template as t } from "lodash"\nconst x = 1;';
    expect(packageBindings(semicolonFree, maskNonCode(semicolonFree), "lodash").named.get("t")).toBe("template");
  });

  it("fileInTarget strips one leading ./ and all trailing slashes", () => {
    expect(fileInTarget("target-app/src/a.ts", "./target-app///")).toBe("src/a.ts");
    expect(fileInTarget("src/a.ts", "")).toBe("src/a.ts");
    expect(fileInTarget("other/src/a.ts", "target-app")).toBe("other/src/a.ts");
  });

  it("namedPairs handles a 200,000 character hostile default in under 2 seconds", () => {
    const hostile = `a = ${"b".repeat(199_996)}`;
    let pairs: [string, string][] = [];
    const elapsed = timed(() => {
      pairs = namedPairs(hostile, ":");
    });
    expect(elapsed).toBeLessThan(2000);
    expect(pairs).toEqual([["a", "a"]]);
  });

  it("maskNonCode handles 200,000 characters of slashes after a word in under 2 seconds", () => {
    const hostile = `${"a".repeat(100_000)}${"/".repeat(100_000)}`;
    let masked = "";
    const elapsed = timed(() => {
      masked = maskNonCode(hostile);
    });
    expect(elapsed).toBeLessThan(2000);
    expect(masked).toHaveLength(200_000);
  });

  it("still masks regex literals that follow a keyword", () => {
    const masked = maskNonCode("function f(){ return /a+b/g; }");
    expect(masked).toContain("return");
    expect(masked).not.toContain("a+b");
  });

  it("packageBindings handles a 200,000 character import tail in under 2 seconds", () => {
    const hostile = `import a ${" ".repeat(199_992)}`;
    let bindings: ReturnType<typeof packageBindings> | undefined;
    const elapsed = timed(() => {
      bindings = packageBindings(hostile, maskNonCode(hostile), "lodash");
    });
    expect(elapsed).toBeLessThan(2000);
    expect(bindings?.values.size).toBe(0);
  });

  it("fileInTarget handles a 200,000 character trailing slash run in under 2 seconds", () => {
    const hostile = `target-app${"/".repeat(199_990)}`;
    let result = "";
    const elapsed = timed(() => {
      result = fileInTarget("target-app/src/a.ts", hostile);
    });
    expect(elapsed).toBeLessThan(2000);
    expect(result).toBe("src/a.ts");
  });
});

describe("probe source literal parsing", () => {
  it("removes import, export-from and require module specifiers, including semicolon-free source", () => {
    const dir = temp("lc-lit-parse-");
    writeFileSync(
      join(dir, "a.ts"),
      [
        'import def, { template as t } from "pkg-a"',
        'import type { T } from "pkg-b"',
        'export { thing } from "pkg-c"',
        'const req = require("pkg-d");',
        'const kept = "keepme";',
      ].join("\n"),
    );
    const literals = sourceLiterals(dir);
    expect(literals).toContain("keepme");
    expect(literals).not.toContain("pkg-a");
    expect(literals).not.toContain("pkg-b");
    expect(literals).not.toContain("pkg-c");
    expect(literals).not.toContain("pkg-d");
  });

  it("handles a 200,000 character semicolon-free import block in under 2 seconds", () => {
    const dir = temp("lc-lit-hostile-");
    writeFileSync(join(dir, "a.ts"), "import x\n".repeat(25_000));
    let literals: string[] = [];
    const elapsed = timed(() => {
      literals = sourceLiterals(dir);
    });
    expect(elapsed).toBeLessThan(2000);
    expect(literals).toEqual([]);
  });
});