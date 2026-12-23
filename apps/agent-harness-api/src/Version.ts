import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { syncCall } from "@agent-harness/core/SyncCalls";

export const SERVER_VERSION = "0.1.0";

declare const __BUILD_ID__: string | undefined;

export const UNKNOWN_BUILD_ID = "unknown";

export function formatBuildId(sha: string | undefined, dirty: boolean): string {
  const clean = sha?.trim() ?? "";
  if (!/^[0-9a-f]{7,64}$/.test(clean)) return UNKNOWN_BUILD_ID;
  return dirty ? `${clean}-dirty` : clean;
}

export function gitBuildId(cwd: string): string {
  const git = (...args: string[]): string | undefined => {
    try {
      const r = syncCall("git (version)", () => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000, windowsHide: true }));
      return r.status === 0 ? r.stdout : undefined;
    } catch {
      return undefined;
    }
  };
  const sha = git("rev-parse", "HEAD");
  if (sha === undefined) return UNKNOWN_BUILD_ID;
  return formatBuildId(sha, (git("status", "--porcelain") ?? "").trim() !== "");
}

export function givenBuildId(value: string): string {
  if (!/^(?:[0-9a-f]{40}(?:-dirty)?|unknown)$/.test(value)) throw new Error("build_id_invalid");
  return value;
}

let cached: string | undefined;

export function buildId(): string {
  if (cached !== undefined) return cached;
  const injected = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : undefined;
  cached = injected !== undefined && injected !== "" ? injected : gitBuildId(resolve(import.meta.dir, "../../.."));
  return cached;
}
