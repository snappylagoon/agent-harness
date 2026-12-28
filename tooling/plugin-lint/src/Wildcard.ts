/** Internal wildcard matching shared by the scanner and the architecture policies. */

/** The wildcard capture when a `./*` export pattern matches a subpath key, else null. */
export function matchWildcard(pattern: string, key: string): string | null {
  const star = pattern.indexOf("*");
  if (star < 0) {
    return null;
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (!key.startsWith(prefix) || !key.endsWith(suffix)) {
    return null;
  }
  return key.slice(prefix.length, key.length - suffix.length);
}
