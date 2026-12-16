import { randomBytes } from "node:crypto";
import { readdirSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { batchPathspecs, parseNameStatus, type BranchFileStatus } from "./BranchDiff";
import { runGit, type GitRunner } from "./Git";

export interface IRestoredFile {
  readonly path: string;
  readonly status: BranchFileStatus;
}

export type CheckpointRestoreResult = { readonly restored: readonly IRestoredFile[] } | { readonly conflicts: readonly string[] };

const GIT = ["--literal-pathspecs", "-c", "core.quotePath=false"];

const names = (text: string): string[] => text.split("\0").filter((part) => part !== "");

/**
 * Puts the files changed between checkpoint `from` and checkpoint `to` back to their `from` state in the working tree.
 * All or nothing: when a file changed after `to` (a change in the working tree since the last checkpoint) is also in the
 * `from..to` set, it answers `{ conflicts }` and writes nothing. A temporary index in the git common dir does the work: the real
 * index, HEAD and branches stay untouched. A file added in the range is deleted, any other is written back from `from`.
 */
export function restoreFromCheckpoint(options: {
  readonly repo: string;
  readonly from: string;
  readonly to: string;
  readonly run?: GitRunner;
  /** Only check: answer what would be restored (or the conflicts) and write nothing. */
  readonly dryRun?: boolean;
}): CheckpointRestoreResult {
  const run = options.run ?? runGit;
  const { from, to } = options;
  const top = resolve(options.repo, run(["rev-parse", "--show-toplevel"], options.repo));
  const common = resolve(top, run(["rev-parse", "--git-common-dir"], top));
  const indexFile = join(common, `agha-restore-${randomBytes(6).toString("hex")}.index`);
  const environment = { ...process.env, GIT_INDEX_FILE: indexFile } as Record<string, string>;
  const inTemp = (args: readonly string[]): string => run([...GIT, ...args], top, { environment });
  try {
    const changed = parseNameStatus(run([...GIT, "diff", "--no-renames", "--name-status", "-z", from, to], top));
    if (changed.size === 0) return { restored: [] };

    inTemp(["read-tree", to]);
    inTemp(["add", "-A"]);
    const later = new Set(names(inTemp(["diff", "--cached", "--no-renames", "--name-only", "-z", to])));
    const conflicts = [...changed.keys()].filter((path) => later.has(path)).sort();
    if (conflicts.length > 0) return { conflicts };

    if (options.dryRun === true) return { restored: [...changed].map(([path, status]) => ({ path, status })) };

    const added = [...changed].filter(([, status]) => status === "added").map(([path]) => path);
    const written = [...changed].filter(([, status]) => status !== "added").map(([path]) => path);
    if (written.length > 0) {
      inTemp(["read-tree", from]);
      for (const batch of batchPathspecs(written)) inTemp(["checkout-index", "-f", "--", ...batch]);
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

/** Removes `dir` and its parents up to `top` while they are empty. */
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
