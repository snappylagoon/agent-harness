// Versioned sidecar binaries (docs/SELF_EDIT.md). Windows locks a running exe, so a new build never replaces the running one: it gets a new path
// (`agent-harness-api-<sha>[.exe]`), and a tiny pointer file (`sidecar-active.json` in the app data folder) says which path is active.
// Pure: no Tauri, no file system. The caller runs the plan's steps. The triple is an argument (src cannot import scripts/).

export const SIDECAR_BASE_NAME = "agent-harness-api";
/** Legacy packed-artifact filename metadata, independent from permission to execute a managed installation. */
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

/** `agent-harness-api-<sha>`, plus `.exe` for a Windows triple. */
export function versionedSidecarName(sha: string, triple = ""): string {
  return `${SIDECAR_BASE_NAME}-${checkSha(sha)}${triple.includes("windows") ? ".exe" : ""}`;
}

/** `<dir>/binaries/agent-harness-api-<sha>[.exe]`, forward slashes. */
export function versionedSidecarPath(dir: string, sha: string, triple = ""): string {
  return `${dir.replace(/[\\/]+$/, "").replaceAll("\\", "/")}/${SIDECAR_BINARIES_DIR}/${versionedSidecarName(sha, triple)}`;
}

export function prevPath(path: string): string {
  return `${path}${PREV_SUFFIX}`;
}

/** Which binary is active, and the one kept for a rollback. */
export type ActiveSidecar = { path: string; prevPath: string | null };

export type BinaryStep =
  /** Copy (never move) the active binary to `to`, replacing what is there: the running file stays untouched. */
  | { op: "keep_prev"; from: string; to: string; replaces: boolean }
  /** Make `pointer` the active one (write the pointer file). */
  | { op: "activate"; pointer: ActiveSidecar };

/** The ordered steps to switch to `next`. The running file (`current`) is only ever read; `next` is a fresh path. */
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

/** Back to the kept binary; the one we leave becomes the new previous. No file is touched. */
export function planRollback(input: { current: string; prev: string | null }): BinaryStep[] {
  return input.prev === null ? [] : [{ op: "activate", pointer: { path: input.prev, prevPath: input.current } }];
}

export function serializeActiveSidecar(active: ActiveSidecar): string {
  return `${JSON.stringify({ path: active.path, prev: active.prevPath })}\n`;
}

/** Tolerant: anything that is not a pointer with a non-empty string `path` gives null. */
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
