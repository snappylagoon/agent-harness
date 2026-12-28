import { randomBytes } from "node:crypto";
import { readdirSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { batchPathspecs, parseNameStatus, type BranchFileStatus } from "./BranchDiff";
import { runGitAsync, type GitRunnerLike } from "./GitAsync";

const ADD_TIMEOUT_MS = 60_000;

export interface IRestoredFile {
  readonly path: string;
  readonly status: BranchFileStatus;
}

export type CheckpointRestoreResult = { readonly restored: readonly IRestoredFile[] } | { readonly conflicts: readonly string[] };

const GIT = ["--literal-pathspecs", "-c", "core.quotePath=false"];

const names = (text: string): string[] => text.split("\0").filter((part) => part !== "");

export async function restoreFromCheckpoint(options: {
  readonly repo: string;
  readonly from: string;
  readonly to: string;
  readonly run?: GitRunnerLike;
  readonly dryRun?: boolean;
}): Promise<CheckpointRestoreResult> {
  const run = options.run ?? runGitAsync;
  const { from, to } = options;
  const top = resolve(options.repo, await run(["rev-parse", "--show-toplevel"], options.repo));
  const common = resolve(top, await run(["rev-parse", "--git-common-dir"], top));
  const indexFile = join(common, `agha-restore-${randomBytes(6).toString("hex")}.index`);
  const environment = { ...process.env, GIT_INDEX_FILE: indexFile } as Record<string, string>;
  const inTemp = async (args: readonly string[], timeoutMs?: number): Promise<string> => await run([...GIT, ...args], top, { environment, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  try {
    const changed = parseNameStatus(await run([...GIT, "diff", "--no-renames", "--name-status", "-z", from, to], top));
    if (changed.size === 0) return { restored: [] };

    await inTemp(["read-tree", to]);
    await inTemp(["add", "-A"], ADD_TIMEOUT_MS);
    const later = new Set(names(await inTemp(["diff", "--cached", "--no-renames", "--name-only", "-z", to])));
    const conflicts = [...changed.keys()].filter((path) => later.has(path)).sort();
    if (conflicts.length > 0) return { conflicts };

    if (options.dryRun === true) return { restored: [...changed].map(([path, status]) => ({ path, status })) };

    const added = [...changed].filter(([, status]) => status === "added").map(([path]) => path);
    const written = [...changed].filter(([, status]) => status !== "added").map(([path]) => path);
    if (written.length > 0) {
      await inTemp(["read-tree", from]);
      for (const batch of batchPathspecs(written)) await inTemp(["checkout-index", "-f", "--", ...batch]);
    }
    for (const path of added) {
      rmSync(join(top, path), { force: true });
      removeEmptyParents(top, dirname(join(top, path)));
    }
    return { restored: [...changed].map(([path, status]) => ({ path, status })) };
  } finally {
    rmSync(indexFile, { force: true });
    rmSync(`${indexFile}.lock`, { force: true });
  }
}

function removeEmptyParents(top: string, dir: string): void {
  let current = dir;
  while (current.length > top.length && current.startsWith(top)) {
    try {
      if (readdirSync(current).length > 0) return;
      rmdirSync(current);
    } catch {
      return;
    }
    current = dirname(current);
  }
}
