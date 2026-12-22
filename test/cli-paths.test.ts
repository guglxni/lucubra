import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../bin/lucubra.ts", import.meta.url));
const REPO = fileURLToPath(new URL("..", import.meta.url));

function run(args: string[]): { status: number | null; stderr: string } {
  const env = { ...process.env };
  delete env["LUCUBRA_ALLOWED_ROOTS"];
  delete env["LUCUBRA_KEY"];
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: REPO, env, encoding: "utf8", timeout: 30_000 });
  return { status: r.status, stderr: r.stderr };
}

describe("command-line path confinement", { timeout: 30_000 }, () => {
  it("verify --dir /etc exits 2 and names the option", () => {
    const r = run(["verify", "--dir", "/etc"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--dir/);
    expect(r.stderr).toMatch(/LUCUBRA_ALLOWED_ROOTS/);
  });

  it("night --root /etc exits 2 and names the option", () => {
    const r = run(["night", "--root", "/etc"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--root/);
  });

  it("asof --root /etc exits 2 and names the option", () => {
    const r = run(["asof", "--root", "/etc"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--root/);
  });

  it("report --root /etc exits 2 and names the option", () => {
    const r = run(["report", "--root", "/etc"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--root/);
  });

  it("plug-test --root /etc exits 2 and names the option", () => {
    const r = run(["plug-test", "--root", "/etc"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--root/);
  });
});
