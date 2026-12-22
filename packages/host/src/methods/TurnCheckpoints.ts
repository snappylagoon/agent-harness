
import { basename } from "node:path";

import { checkpointDiff, listCheckpoints, removeCheckpoints, takeCheckpoint } from "@agent-harness/plugin-projects";
import type { GitRunner, ICheckpoint, ICheckpointFile } from "@agent-harness/plugin-projects";

import { baseSnapshotId } from "../Snapshots";
import type { SnapshotFileDiff, SnapshotFileStat, SnapshotHunk, SnapshotStatus } from "../Snapshots";

/** How the agent works in the tracked repos. A worktree is the session's own checkout (undo works); in place is the person's own repo (view only). */
export const RepoMode = { Worktree: "worktree", InPlace: "in_place" } as const;
export type RepoMode = (typeof RepoMode)[keyof typeof RepoMode];

export type TrackedRepos = { readonly mode: RepoMode; readonly repos: readonly string[] };

export type TurnCheckpointHost = { taskFolderRepos?(sessionId: string): Promise<readonly string[]>; trackedRepos?(sessionId: string): Promise<TrackedRepos> };

export type TurnCheckpointOptions = { readonly run?: GitRunner | undefined };

const BASE_SUFFIX = ".base";
const isBase = (turnId: string): boolean => turnId.endsWith(BASE_SUFFIX);

export async function taskFolderRepos(host: TurnCheckpointHost, sessionId: string): Promise<readonly string[]> {
  return host.taskFolderRepos === undefined ? [] : await host.taskFolderRepos(sessionId);
}

/** Where turn changes are recorded and read: the task folder's worktrees, or the linked repos edited in place (view only). */
export async function trackedRepos(host: TurnCheckpointHost, sessionId: string): Promise<TrackedRepos> {
  if (host.trackedRepos !== undefined) {
    return await host.trackedRepos(sessionId);
  }
  return { mode: RepoMode.Worktree, repos: await taskFolderRepos(host, sessionId) };
}

const warnCheckpoint = (what: string, repo: string, error: unknown): void => console.warn(`turn checkpoint ${what} failed in ${repo}: ${error instanceof Error ? error.message : String(error)}`);

/** Deletes the hidden checkpoint refs of a session, so they do not pile up in the repo after it is deleted. */
export function removeTurnCheckpoints(repos: readonly string[], sessionId: string, options: TurnCheckpointOptions = {}): void {
  for (const repo of repos) {
    try {
      removeCheckpoints({ ...gitOf(repo, options), sessionId });
    } catch (error) {
      warnCheckpoint("cleanup", repo, error);
    }
  }
}

export const gitOf = (repo: string, options: TurnCheckpointOptions) => ({ repo, ...(options.run === undefined ? {} : { run: options.run }) });

/** In place, a base is taken at each turn start, so what the person changed between turns is not credited to the turn. In a worktree only the first turn needs one. */
export function checkpointTurnStart(repos: readonly string[], sessionId: string, turnId: string, options: TurnCheckpointOptions = {}, mode: RepoMode = RepoMode.Worktree): void {
  for (const repo of repos) {
    try {
      if (mode === RepoMode.InPlace || listCheckpoints({ ...gitOf(repo, options), sessionId }).length === 0) {
        takeCheckpoint({ ...gitOf(repo, options), sessionId, turnId: baseSnapshotId(turnId) });
      }
    } catch (error) {
      warnCheckpoint("base", repo, error);
    }
  }
}

export function checkpointTurnEnd(repos: readonly string[], sessionId: string, turnId: string, options: TurnCheckpointOptions = {}): number | null {
  let taken = false;
  for (const repo of repos) {
    try {
      takeCheckpoint({ ...gitOf(repo, options), sessionId, turnId });
      taken = true;
    } catch (error) {
      warnCheckpoint("end", repo, error);
    }
  }
  if (!taken) {
    return null;
  }
  return turnChangesFromRefs(repos, sessionId, options).find((turn) => turn.turnId === turnId)?.files.length ?? 0;
}

const STATUS: Record<string, SnapshotStatus> = { added: "added", modified: "modified", deleted: "deleted" };

export const repoLabelledPath = (repos: readonly string[], repo: string, path: string): string => (repos.length > 1 ? `${basename(repo)}/${path}` : path);

const statOf = (repos: readonly string[], repo: string, file: ICheckpointFile): SnapshotFileStat => ({
  path: repoLabelledPath(repos, repo, file.path),
  status: STATUS[file.status] ?? "modified",
  added: file.added,
  removed: file.removed,
});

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

export function turnChangesFromRefs(repos: readonly string[], sessionId: string, options: TurnCheckpointOptions = {}): TurnFilesFromRefs[] {
  const byTurn = new Map<string, SnapshotFileStat[]>();
  for (const repo of repos) {
    try {
      for (const pair of endedPairs(repo, sessionId, options)) {
        const diff = checkpointDiff({ ...gitOf(repo, options), from: pair.from.ref, to: pair.to.ref });
        byTurn.set(pair.turnId, [...(byTurn.get(pair.turnId) ?? []), ...diff.files.map((file) => statOf(repos, repo, file))]);
      }
    } catch {
    }
  }
  const sum = (files: readonly SnapshotFileStat[], key: "added" | "removed"): number => files.reduce((total, file) => total + (file[key] ?? 0), 0);
  return [...byTurn].map(([turnId, files]) => ({ turnId, files, added: sum(files, "added"), removed: sum(files, "removed") }));
}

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
