/**
 * Night labels are used as one path segment in runs/, report/ and the VEX feed,
 * so they may only contain characters that are safe in a file name.
 */
const NIGHT_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const LABEL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

/** The checked label, rebuilt from the allowed characters so no other input can pass through. */
export function nightLabel(value: string): string {
  const match = NIGHT_LABEL_RE.exec(value);
  if (match === null || match[0] !== value) {
    throw new Error(
      `invalid night label ${JSON.stringify(value)}: must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ` +
        '(1-64 characters; letters, digits, "_" and "-" are allowed, starting with a letter or digit)',
    );
  }
  return Array.from(value, (c) => LABEL_CHARS.charAt(LABEL_CHARS.indexOf(c))).join("");
}
