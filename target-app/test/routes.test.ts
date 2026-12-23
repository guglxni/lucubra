import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

describe("target-app routes", () => {
  it("answers health", () => expect(handle("GET", "/health", {}).body).toEqual({ ok: true }));
  it("returns the owner team", () => expect(handle("GET", "/packages/owner", { name: "api" }).body).toEqual({ team: "platform" }));
  it("checks a range", () => expect(handle("GET", "/packages/compat", { name: "web", range: "^1.0.0" }).body).toEqual({ compatible: true }));
  it("labels a package", () => {
    expect(handle("GET", "/packages/label", { name: "api" }).body).toEqual({ label: "api v2.4.1" });
    expect(handle("GET", "/packages/label", { name: "api", as: "other" }).status).toBe(400);
  });
  it("404s unknown packages and paths", () => {
    expect(handle("GET", "/packages/owner", { name: "nope" }).status).toBe(404);
    expect(handle("POST", "/health", {}).status).toBe(404);
  });
});
