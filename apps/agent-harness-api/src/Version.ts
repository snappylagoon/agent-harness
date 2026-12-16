import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

/** The version the server reports (`/healthz`, `GET /api/v1/harness/meta`). A test keeps it equal to this app's package.json. */
export const SERVER_VERSION = "0.1.0";

/** Injected by `scripts/BuildSidecar.ts` (Bun.build `define`) into a compiled program; absent when running from source. */
declare const __BUILD_ID__: string | undefined;

export const UNKNOWN_BUILD_ID = "unknown";

/** The build id: the full git commit sha, then `-dirty` when the working tree had uncommitted changes. `unknown` when git is not available. */
export function formatBuildId(sha: string | undefined, dirty: boolean): string {
  const clean = sha?.trim() ?? "";
  if (!/^[0-9a-f]{7,64}$/.test(clean)) return UNKNOWN_BUILD_ID;
  return dirty ? `${clean}-dirty` : clean;
}

/** Reads the id from git in `cwd`; never throws. */
export function gitBuildId(cwd: string): string {
  const git = (...args: string[]): string | undefined => {
    try {
      const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000, windowsHide: true });
      return r.status === 0 ? r.stdout : undefined;
    } catch {
      return undefined;
    }
  };
  const sha = git("rev-parse", "HEAD");
  if (sha === undefined) return UNKNOWN_BUILD_ID;
  return formatBuildId(sha, (git("status", "--porcelain") ?? "").trim() !== "");
}

/** A build id given on the command line (`--build-id`): a full sha, optionally `-dirty`, or `unknown`; anything else is refused. */
export function givenBuildId(value: string): string {
  if (!/^(?:[0-9a-f]{40}(?:-dirty)?|unknown)$/.test(value)) throw new Error("build_id_invalid");
  return value;
}

let cached: string | undefined;

/** The id of this build: the build-time constant of a compiled program, else computed once from git in the repository root. */
export function buildId(): string {
  if (cached !== undefined) return cached;
  const injected = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : undefined;
  cached = injected !== undefined && injected !== "" ? injected : gitBuildId(resolve(import.meta.dir, "../../.."));
  return cached;
}
