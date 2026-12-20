
export const SIDECAR_BASE_NAME = "agent-harness-api";
export const BUNDLED_SIDECAR_PROGRAM = `binaries/${SIDECAR_BASE_NAME}`;
export const SIDECAR_BINARIES_DIR = "binaries";
export const ACTIVE_SIDECAR_FILE = "sidecar-active.json";
export const PREV_SUFFIX = ".prev";

const SHA = /^[0-9a-f]{7,40}$/;

function checkSha(sha: string): string {
  if (!SHA.test(sha)) {
    throw new Error(`not a build id (7 to 40 lowercase hex characters): ${JSON.stringify(sha)}`);
  }
  return sha;
}

export function versionedSidecarName(sha: string, triple = ""): string {
  return `${SIDECAR_BASE_NAME}-${checkSha(sha)}${triple.includes("windows") ? ".exe" : ""}`;
}

export function versionedSidecarPath(dir: string, sha: string, triple = ""): string {
  return `${dir.replace(/[\\/]+$/, "").replaceAll("\\", "/")}/${SIDECAR_BINARIES_DIR}/${versionedSidecarName(sha, triple)}`;
}

export function prevPath(path: string): string {
  return `${path}${PREV_SUFFIX}`;
}

export type ActiveSidecar = { path: string; prevPath: string | null };

export type BinaryStep =
  | { op: "keep_prev"; from: string; to: string; replaces: boolean }
  | { op: "activate"; pointer: ActiveSidecar };

export function planBinarySwitch(input: { current: string | null; next: string; existing: readonly string[] }): BinaryStep[] {
  const { current, next, existing } = input;
  if (current === next) {
    return [];
  }
  if (current === null) {
    return [{ op: "activate", pointer: { path: next, prevPath: null } }];
  }
  const to = prevPath(current);
  if (to === next) {
    throw new Error(`the new binary path would be the kept previous one: ${next}`);
  }
  return [
    { op: "keep_prev", from: current, to, replaces: existing.includes(to) },
    { op: "activate", pointer: { path: next, prevPath: to } },
  ];
}

export function planRollback(input: { current: string; prev: string | null }): BinaryStep[] {
  return input.prev === null ? [] : [{ op: "activate", pointer: { path: input.prev, prevPath: input.current } }];
}

export function serializeActiveSidecar(active: ActiveSidecar): string {
  return `${JSON.stringify({ path: active.path, prev: active.prevPath })}\n`;
}

export function parseActiveSidecar(text: string): ActiveSidecar | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const { path, prev } = raw as { path?: unknown; prev?: unknown };
  if (typeof path !== "string" || path === "") {
    return null;
  }
  return { path, prevPath: typeof prev === "string" && prev !== "" ? prev : null };
}
