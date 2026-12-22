/**
 * The demo API's routes. Each handler takes a parsed query and returns a JSON
 * body, so probes can drive them without a network.
 */
import _ from "lodash";
import semver from "semver";

export type Query = Record<string, string | undefined>;
export interface Reply { status: number; body: unknown }
export type Handler = (query: Query) => Reply;

const packages: Record<string, { name: string; version: string; owner: { team: string } }> = {
  api: { name: "api", version: "2.4.1", owner: { team: "platform" } },
  web: { name: "web", version: "1.9.0", owner: { team: "frontend" } },
};

export const routes: Record<string, Handler> = {
  "GET /health": () => ({ status: 200, body: { ok: true } }),

  // lodash is only used through get(); template() and toNumber() are never called.
  "GET /packages/owner": (q) => {
    const pkg = packages[q.name ?? ""];
    if (!pkg) return { status: 404, body: { error: "unknown package" } };
    return { status: 200, body: { team: _.get(pkg, "owner.team", "unassigned") } };
  },

  // Seeded reachable path: the caller controls the range string that semver parses.
  "GET /packages/compat": (q) => {
    const pkg = packages[q.name ?? ""];
    if (!pkg) return { status: 404, body: { error: "unknown package" } };
    const range = q.range ?? "*";
    return { status: 200, body: { compatible: semver.satisfies(pkg.version, range) } };
  },
};

export function handle(method: string, path: string, query: Query): Reply {
  const handler = routes[`${method} ${path}`];
  return handler ? handler(query) : { status: 404, body: { error: "not found" } };
}
