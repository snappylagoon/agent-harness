/**
 * Turn checkpoints of a session in a task folder (docs/CHANGES.md): one hidden-ref checkpoint per repo worktree after each turn, taken with
 * `plugin-projects/Checkpoints`. The user's index, HEAD and branches stay untouched. A turn's changes are the diff from the checkpoint before it
 * (the turn's own `.base` for the first turn) to its own. A session with no task folder keeps the hidden-repo snapshots of `Snapshots.ts` for list and diff; it cannot undo (`TurnRestore.ts`).
 */

import { basename } from "node:path";

import { checkpointDiff, listCheckpoints, takeCheckpoint } from "@agent-harness/plugin-projects";
import type { GitRunner, ICheckpoint, ICheckpointFile } from "@agent-harness/plugin-projects";

import { baseSnapshotId } from "../Snapshots";
import type { SnapshotFileDiff, SnapshotFileStat, SnapshotHunk, SnapshotStatus } from "../Snapshots";

/** What the logic needs of the host: the repo worktrees of a session (empty when it is not in a task folder). */
export type TurnCheckpointHost = { taskFolderRepos?(sessionId: string): Promise<readonly string[]> };

export type TurnCheckpointOptions = { readonly run?: GitRunner | undefined };

const BASE_SUFFIX = ".base";
const isBase = (turnId: string): boolean => turnId.endsWith(BASE_SUFFIX);

/** The worktree paths of the session's repos; empty when the session has no task folder. */
export async function taskFolderRepos(host: TurnCheckpointHost, sessionId: string): Promise<readonly string[]> {
  return host.taskFolderRepos === undefined ? [] : await host.taskFolderRepos(sessionId);
}

export const gitOf = (repo: string, options: TurnCheckpointOptions) => ({ repo, ...(options.run === undefined ? {} : { run: options.run }) });

/**
 * The start of a turn: the first one of a session with no checkpoint takes `<turn>.base`, so turn 1 has a base. Later turns start from the end of the one before.
 * A failing repo is dropped: a checkpoint never fails a turn.
 */
export function checkpointTurnStart(repos: readonly string[], sessionId: string, turnId: string, options: TurnCheckpointOptions = {}): void {
  for (const repo of repos) {
    try {
      if (listCheckpoints({ ...gitOf(repo, options), sessionId }).length === 0) {
        takeCheckpoint({ ...gitOf(repo, options), sessionId, turnId: baseSnapshotId(turnId) });
      }
    } catch {
      // dropped
    }
  }
}

/** The end of a turn (ended, failed or cancelled): one checkpoint per repo; a turn that has one already is skipped. Answers the number of files the turn changed. */
export function checkpointTurnEnd(repos: readonly string[], sessionId: string, turnId: string, options: TurnCheckpointOptions = {}): number | null {
  let taken = false;
  for (const repo of repos) {
    try {
      takeCheckpoint({ ...gitOf(repo, options), sessionId, turnId });
      taken = true;
    } catch {
      // dropped
    }
  }
  if (!taken) {
    return null;
  }
  return turnChangesFromRefs(repos, sessionId, options).find((turn) => turn.turnId === turnId)?.files.length ?? 0;
}

const STATUS: Record<string, SnapshotStatus> = { added: "added", modified: "modified", deleted: "deleted" };

/** The path as the wire shows it: with several repos the repo name comes first. */
export const repoLabelledPath = (repos: readonly string[], repo: string, path: string): string => (repos.length > 1 ? `${basename(repo)}/${path}` : path);

const statOf = (repos: readonly string[], repo: string, file: ICheckpointFile): SnapshotFileStat => ({
  path: repoLabelledPath(repos, repo, file.path),
  status: STATUS[file.status] ?? "modified",
  added: file.added,
  removed: file.removed,
});

/** The ended turns of a repo in order, each with the checkpoint to compare from: the one before it (a `.base` is a start, never a turn). */
export function endedPairs(repo: string, sessionId: string, options: TurnCheckpointOptions): { readonly turnId: string; readonly from: ICheckpoint; readonly to: ICheckpoint }[] {
  const all = listCheckpoints({ ...gitOf(repo, options), sessionId });
  const out: { turnId: string; from: ICheckpoint; to: ICheckpoint }[] = [];
  all.forEach((to, i) => {
    const from = all[i - 1];
    if (!isBase(to.turnId) && from !== undefined) {
      out.push({ turnId: to.turnId, from, to });
    }
  });
  return out;
}

export type TurnFilesFromRefs = { readonly turnId: string; readonly files: readonly SnapshotFileStat[]; readonly added: number; readonly removed: number };

/** The list of `sessions.turn_changes.list`, from the refs of every repo. */
export function turnChangesFromRefs(repos: readonly string[], sessionId: string, options: TurnCheckpointOptions = {}): TurnFilesFromRefs[] {
  const byTurn = new Map<string, SnapshotFileStat[]>();
  for (const repo of repos) {
    try {
      for (const pair of endedPairs(repo, sessionId, options)) {
        const diff = checkpointDiff({ ...gitOf(repo, options), from: pair.from.ref, to: pair.to.ref });
        byTurn.set(pair.turnId, [...(byTurn.get(pair.turnId) ?? []), ...diff.files.map((file) => statOf(repos, repo, file))]);
      }
    } catch {
      // a repo that cannot be read shows no turns
    }
  }
  const sum = (files: readonly SnapshotFileStat[], key: "added" | "removed"): number => files.reduce((total, file) => total + (file[key] ?? 0), 0);
  return [...byTurn].map(([turnId, files]) => ({ turnId, files, added: sum(files, "added"), removed: sum(files, "removed") }));
}

/** One section per file of a unified patch, in the order git lists the files. */
export function parsePatch(text: string): { binary: boolean; hunks: SnapshotHunk[] }[] {
  const sections: { binary: boolean; hunks: SnapshotHunk[] }[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      sections.push({ binary: false, hunks: [] });
      continue;
    }
    const section = sections[sections.length - 1];
    if (section === undefined) {
      continue;
    }
    const hunk = section.hunks[section.hunks.length - 1];
    if (line.startsWith("@@")) {
      section.hunks.push({ header: line, lines: [] });
    } else if (hunk === undefined) {
      section.binary = section.binary || line.startsWith("Binary files ") || line.startsWith("GIT binary patch");
    } else if (line.startsWith("+")) {
      hunk.lines.push({ kind: "added", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "removed", text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ kind: "same", text: line.slice(1) });
    }
  }
  return sections;
}

/** The diff of `sessions.turn_changes.diff` for one turn; null when no repo has the turn. `path` is as shown (with the repo name first when there are several repos). */
export function turnDiffFromRefs(repos: readonly string[], sessionId: string, turnId: string, path: string | undefined, options: TurnCheckpointOptions = {}): SnapshotFileDiff[] | null {
  let found = false;
  const files: SnapshotFileDiff[] = [];
  for (const repo of repos) {
    const pair = endedPairs(repo, sessionId, options).find((one) => one.turnId === turnId);
    if (pair === undefined) {
      continue;
    }
    found = true;
    let inRepo = path;
    if (path !== undefined && repos.length > 1) {
      const prefix = `${basename(repo)}/`;
      if (!path.startsWith(prefix)) {
        continue;
      }
      inRepo = path.slice(prefix.length);
    }
    const diff = checkpointDiff({ ...gitOf(repo, options), from: pair.from.ref, to: pair.to.ref, ...(inRepo === undefined ? {} : { path: inRepo }) });
    const sections = parsePatch(diff.patch);
    diff.files.forEach((file, i) => files.push({ ...statOf(repos, repo, file), binary: sections[i]?.binary ?? false, hunks: sections[i]?.hunks ?? [] }));
  }
  return found ? files : null;
}
