import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

describe("package label route", () => {
  it("labels a package", () => expect(handle("GET", "/packages/label", { name: "api" }).body).toEqual({ label: "api v2.4.1" }));
  it("refuses a variable name the template does not use", () => expect(handle("GET", "/packages/label", { name: "api", as: "other" }).status).toBe(400));
  it("404s an unknown package", () => expect(handle("GET", "/packages/label", { name: "nope" }).status).toBe(404));
});
