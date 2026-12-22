import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SYSTEM_BIN_DIRS, systemBin } from "../src/util/bin.ts";

const touched = new Map<string, string | undefined>();

function setEnv(name: string, value: string | undefined): void {
  if (!touched.has(name)) touched.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  for (const [name, value] of touched) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  touched.clear();
});

describe("systemBin", () => {
  it("finds a system executable in a fixed absolute folder", () => {
    setEnv("LUCUBRA_BIN_SH", undefined);
    const bin = systemBin("sh");
    expect(SYSTEM_BIN_DIRS).toContain(bin.slice(0, bin.length - "/sh".length));
    expect(bin.startsWith("/")).toBe(true);
  });

  it("uses an absolute LUCUBRA_BIN_<NAME> override, converting dashes", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-bin-"));
    const bin = join(dir, "my-tool");
    writeFileSync(bin, "#!/bin/sh\nexit 0\n");
    chmodSync(bin, 0o755);
    setEnv("LUCUBRA_BIN_MY_TOOL", bin);
    try {
      expect(systemBin("my-tool")).toBe(bin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a relative override and names the variable", () => {
    setEnv("LUCUBRA_BIN_MY_TOOL", "bin/my-tool");
    expect(() => systemBin("my-tool")).toThrow(/LUCUBRA_BIN_MY_TOOL/);
    expect(() => systemBin("my-tool")).toThrow(/absolute/);
  });

  it("names the tool, fixed folders and variable when nothing is found", () => {
    setEnv("LUCUBRA_BIN_LC_NO_SUCH_TOOL", undefined);
    expect(() => systemBin("lc-no-such-tool")).toThrow(/lc-no-such-tool/);
    expect(() => systemBin("lc-no-such-tool")).toThrow(/\/usr\/bin/);
    expect(() => systemBin("lc-no-such-tool")).toThrow(/LUCUBRA_BIN_LC_NO_SUCH_TOOL/);
  });
});