/** Minimal semver ordering for x.y.z versions (pre-release sorts before release). */
export function parseVersion(v: string): [number, number, number, string] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ""];
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`not a semver version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] as number) - (pb[i] as number);
    if (d !== 0) return Math.sign(d);
  }
  if (pa[3] === pb[3]) return 0;
  if (pa[3] === "") return 1;
  if (pb[3] === "") return -1;
  return pa[3] < pb[3] ? -1 : 1;
}
