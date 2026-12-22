import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALLOWED_ROOTS_ENV, allowedRoots, confinePath } from "../src/util/safe-path.ts";

const originalAllowed = process.env[ALLOWED_ROOTS_ENV];

beforeEach(() => {
  delete process.env[ALLOWED_ROOTS_ENV];
});

afterEach(() => {
  if (originalAllowed === undefined) delete process.env[ALLOWED_ROOTS_ENV];
  else process.env[ALLOWED_ROOTS_ENV] = originalAllowed;
});

describe("allowedRoots", () => {
  it("lists the real working, temp and existing ~/.lucubra folders", () => {
    const roots = allowedRoots();
    expect(roots).toContain(realpathSync(process.cwd()));
    expect(roots).toContain(realpathSync(tmpdir()));
    const home = join(homedir(), ".lucubra");
    mkdirSync(home, { recursive: true });
    expect(allowedRoots()).toContain(realpathSync(home));
  });

  it("adds existing LUCUBRA_ALLOWED_ROOTS entries and skips missing ones", () => {
    const extra = mkdtempSync(join(homedir(), "lc-safe-roots-"));
    const missing = join(extra, "missing");
    process.env[ALLOWED_ROOTS_ENV] = [extra, missing].join(":");
    try {
      const roots = allowedRoots();
      expect(roots).toContain(realpathSync(extra));
      expect(roots).not.toContain(missing);
    } finally {
      rmSync(extra, { recursive: true, force: true });
    }
  });
});

describe("confinePath", () => {
  it("accepts paths under the working directory, temp and ~/.lucubra", () => {
    expect(confinePath("package.json", "--config")).toBe(realpathSync("package.json"));
    const tempFile = join(tmpdir(), `lc-safe-${process.pid}`);
    writeFileSync(tempFile, "x");
    try {
      expect(confinePath(tempFile, "--osv-json")).toBe(realpathSync(tempFile));
    } finally {
      rmSync(tempFile, { force: true });
    }
    const homeDir = join(homedir(), ".lucubra");
    mkdirSync(homeDir, { recursive: true });
    expect(confinePath(join(homeDir, "lucubra.key"), "--key")).toBe(join(realpathSync(homeDir), "lucubra.key"));
  });

  it("accepts a missing file under an allowed folder", () => {
    const missing = join(tmpdir(), `lc-missing-${process.pid}`, "result.json");
    expect(confinePath(missing, "--osv-json")).toBe(join(realpathSync(tmpdir()), `lc-missing-${process.pid}`, "result.json"));
  });

  it("refuses a path outside the allowed roots and names the option and env var", () => {
    expect(() => confinePath("/etc/hosts", "--dir")).toThrow(/--dir/);
    expect(() => confinePath("/etc/hosts", "--dir")).toThrow(/LUCUBRA_ALLOWED_ROOTS/);
    expect(() => confinePath("/etc/hosts", "--dir")).toThrow(/allowed roots/);
  });

  it("refuses a symlink that points outside", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-safe-link-"));
    const link = join(dir, "escape");
    symlinkSync("/etc", link);
    try {
      expect(() => confinePath(join(link, "hosts"), "--root")).toThrow(/--root/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a sibling whose name only shares the allowed prefix", () => {
    const holder = mkdtempSync(join(homedir(), "lc-safe-prefix-"));
    const allowed = join(holder, "a");
    const sibling = join(holder, "ab");
    mkdirSync(allowed);
    mkdirSync(sibling);
    process.env[ALLOWED_ROOTS_ENV] = allowed;
    try {
      expect(confinePath(join(allowed, "file.json"), "--config")).toBe(join(realpathSync(allowed), "file.json"));
      expect(() => confinePath(join(sibling, "file.json"), "--config")).toThrow(/outside the allowed roots/);
    } finally {
      rmSync(holder, { recursive: true, force: true });
    }
  });

  it("refuses a path that climbs out of an allowed folder with ..", () => {
    expect(() => confinePath(join(tmpdir(), "..", "..", "..", "..", "..", "..", "etc", "hosts"), "--dir")).toThrow(/--dir/);
    expect(() => confinePath("../../../../../../../../etc/hosts", "--dir")).toThrow(/outside the allowed roots/);
  });

  it("refuses a dangling symlink whose target lies outside", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-safe-dangling-"));
    symlinkSync("/etc/lc-does-not-exist", join(dir, "new"));
    try {
      expect(() => confinePath(join(dir, "new"), "--root")).toThrow(/--root/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
