/**
 * Code-unit order, exactly the order of the default string sort. It must not
 * depend on the machine's locale: some of these arrays are hashed.
 */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
