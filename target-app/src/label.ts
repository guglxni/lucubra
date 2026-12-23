import _ from "lodash";
import type { Handler } from "./routes.ts";

type Named = { name: string; version: string };

/** Seeded reachable path: the caller names the template variable that lodash compiles (CVE-2021-23337). */
export function labelRoutes(packages: Record<string, Named>): Record<string, Handler> {
  return {
    "GET /packages/label": (q) => {
      const found = packages[q.name ?? ""];
      if (!found) return { status: 404, body: { error: "unknown package" } };
      try {
        const label = _.template("<%= pkg.name %> v<%= pkg.version %>", { variable: q.as ?? "pkg" });
        return { status: 200, body: { label: label(found) } };
      } catch {
        return { status: 400, body: { error: "unknown template variable" } };
      }
    },
  };
}
