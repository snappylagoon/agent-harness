/**
 * Branch changes (docs/CHANGES.md): what the branch of each repo worktree of a session's task folder changed since its recorded base.
 * The list is numstat only (capped, with a truncated marker); the patch of one file is read on demand. A session with no task folder answers `{ off }`.
 */

import { basename } from "node:path";

import type { AiCaller } from "@agent-harness/core";
import { branchDiff, branchFileDiff, runGitAsync } from "@agent-harness/plugin-projects";
import type { BranchFileStatus, BranchLineCounts, GitRunnerLike } from "@agent-harness/plugin-projects";
import { SessionAction, loadSession } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { SnapshotOff } from "../Snapshots";
import type { SnapshotFileDiff, SnapshotOffResult, SnapshotStatus } from "../Snapshots";
import { parsePatch, taskFolderRepos } from "./TurnCheckpoints";
import type { TurnCheckpointHost } from "./TurnCheckpoints";

export type BranchChangesHost = Pick<IHost, "withEnv"> & TurnCheckpointHost;

export type BranchChangeFile = { readonly path: string; readonly status: SnapshotStatus } & BranchLineCounts;
export type BranchChangesRepo = {
  /** The folder name of the repo worktree. */
  readonly repo: string;
  readonly branch: string | null;
  /** The recorded base the diff starts from; null when none resolves. */
  readonly base: string | null;
  readonly files: readonly BranchChangeFile[];
  readonly truncated: boolean;
  readonly omitted: number;
};
export type BranchChangesListOutput = { readonly repos: readonly BranchChangesRepo[] } | SnapshotOffResult;
export type BranchChangesDiffOutput = (SnapshotFileDiff & { readonly repo: string; readonly truncated: boolean }) | SnapshotOffResult;

export type BranchChangesInput = { readonly caller: AiCaller; readonly sessionId: string; readonly run?: GitRunnerLike | undefined };
export type BranchChangesDiffInput = BranchChangesInput & { readonly path: string; readonly repo?: string | undefined };

const STATUS: Record<BranchFileStatus, SnapshotStatus> = { added: "added", modified: "modified", deleted: "deleted", other: "modified" };

async function branchOf(repo: string, run: GitRunnerLike): Promise<string | null> {
  try {
    return (await run(["symbolic-ref", "--short", "-q", "HEAD"], repo)).trim() || null;
  } catch {
    return null;
  }
}

async function open(host: BranchChangesHost, input: BranchChangesInput): Promise<readonly string[] | SnapshotOffResult> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View }));
  const repos = await taskFolderRepos(host, input.sessionId);
  return repos.length === 0 ? { off: SnapshotOff.NoFolder } : repos;
}

export async function branchChangesList(host: BranchChangesHost, input: BranchChangesInput): Promise<BranchChangesListOutput> {
  const opened = await open(host, input);
  if ("off" in opened) {
    return opened;
  }
  const run = input.run ?? runGitAsync;
  // the repos are read together; the git limiter bounds the processes
  const repos = await Promise.all(opened.map(async (repo): Promise<BranchChangesRepo> => {
    const branch = await branchOf(repo, run);
    try {
      const diff = await branchDiff({ repo, run, ...(branch === null ? {} : { branch }) });
      return { repo: basename(repo), branch, base: diff.base, files: diff.files.map((file) => ({ ...file, status: STATUS[file.status] })), truncated: diff.truncated, omitted: diff.omitted };
    } catch {
      // a repo with no base that resolves, or that git cannot read, shows no files
      return { repo: basename(repo), branch, base: null, files: [], truncated: false, omitted: 0 };
    }
  }));
  return { repos };
}

export async function branchChangesDiff(host: BranchChangesHost, input: BranchChangesDiffInput): Promise<BranchChangesDiffOutput> {
  const opened = await open(host, input);
  if ("off" in opened) {
    return opened;
  }
  const run = input.run ?? runGitAsync;
  const candidates = opened.filter((repo) => input.repo === undefined || basename(repo) === input.repo);
  for (const repo of candidates) {
    const branch = await branchOf(repo, run);
    const where = { repo, run, ...(branch === null ? {} : { branch }) };
    try {
      const stat = (await branchDiff({ ...where, paths: [input.path] })).files[0];
      if (stat === undefined && candidates.length > 1) {
        continue;
      }
      const patch = await branchFileDiff({ ...where, path: input.path });
      const section = parsePatch(patch.patch)[0];
      return {
        repo: basename(repo),
        path: input.path,
        status: stat === undefined ? "modified" : STATUS[stat.status],
        added: stat?.added ?? 0,
        removed: stat?.removed ?? 0,
        binary: section?.binary ?? false,
        hunks: section?.hunks ?? [],
        truncated: patch.truncated,
      };
    } catch {
      // the next repo
    }
  }
  return { repo: input.repo ?? "", path: input.path, status: "modified", added: 0, removed: 0, binary: false, hunks: [], truncated: false };
}
