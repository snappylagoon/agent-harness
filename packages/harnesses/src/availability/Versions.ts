/** A version found in free text such as `claude 2.1.3 (Claude Code)` or `codex-cli 0.161.0`. */
export type ParsedVersion = readonly [major: number, minor: number, patch: number];

/** The first `major.minor[.patch]` in the text, or `null` when there is none. */
export function parseVersion(text: string): ParsedVersion | null {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  if (match === null) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer; `null` when either has no version. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) {
    return null;
  }
  for (let i = 0; i < 3; i++) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}
