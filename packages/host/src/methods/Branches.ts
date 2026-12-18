/**
 * Branches (docs/BRANCHES.md): the local git branches of the repo folders a session reaches, and the switch of one folder to another branch.
 *
 * Switch, one folder, in the order the guards run (the first that fails refuses; nothing is written by a refusal):
 *
 * | state     | event                        | next                                              |
 * |-----------|------------------------------|---------------------------------------------------|
 * | asked     | folder is not the session's  | refused `invalid_input`                           |
 * | asked     | a turn runs, or a switch runs| refused `switch_busy`                             |
 * | asked     | branch is not a local branch | refused `branch_not_found`                        |
 * | asked     | branch is the current one    | done (nothing to do)                              |
 * | asked     | another worktree has it      | refused `branch_checked_out_elsewhere`            |
 * | asked     | tracked files changed        | refused `working_tree_dirty`                      |
 * | asked     | all clear                    | switching: plain `git switch <branch>`, never forced |
 * | switching | git succeeds                 | done: the bus tells `session.branch_switched`     |
 * | switching | git refuses                  | refused (`working_tree_dirty` or `switch_busy`)   |
 */

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { GitError, runGitAsync, samePath, scanWorktrees } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { SessionAction, SessionConflict, SessionNotFound, SessionRefused, loadSession } from "@agent-harness/sessions/services";
import { sessionTurnStateTerminal } from "@agent-harness/sessions";

import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";

export type BranchesHost = Pick<IHost, "tenant" | "withEnv" | "bus" | "listTurns"> & {
  /** The git folders the session reaches (its task folder's repo worktrees, its project's repos, or the folders given for chats); each may or may not be a repo. */
  sessionGitFolders(sessionId: string): Promise<readonly string[]>;
};

export type BranchEntry = { readonly name: string; readonly current: boolean; readonly checkedOutIn: string | null };
export type RepoBranches = { readonly path: string; readonly current: string | null; readonly dirty: boolean; readonly branches: readonly BranchEntry[] };
export type BranchesListOutput = { readonly repos: readonly RepoBranches[] };

export type BranchesInput = { readonly caller: AiCaller; readonly sessionId: string; readonly run?: GitRunnerLike | undefined };
export type BranchesSwitchInput = BranchesInput & { readonly repo: string; readonly branch: string };

const TIMEOUT_MS = 20_000;
const HEADS = "refs/heads/";

/** Repo folders being switched now, by folder key: a second switch of one folder is `switch_busy`. */
const switching = new Set<string>();

async function ask(run: GitRunnerLike, repo: string, args: readonly string[]): Promise<string | null> {
  try {
    return await run(args, repo, { timeoutMs: TIMEOUT_MS });
  } catch {
    return null;
  }
}

/** The branches of one folder; null when it is not a git repo (or git cannot read it). */
export async function readRepoBranches(path: string, run: GitRunnerLike = runGitAsync): Promise<RepoBranches | null> {
  const top = await ask(run, path, ["rev-parse", "--show-toplevel"]);
  if (top === null || top === "") {
    return null;
  }
  const [head, refs, status] = await Promise.all([
    ask(run, path, ["symbolic-ref", "--short", "-q", "HEAD"]),
    ask(run, path, ["for-each-ref", "--format=%(refname)", HEADS]),
    // tracked files only: an untracked file does not stop `git switch`
    ask(run, path, ["status", "--porcelain=v1", "--untracked-files=no"]),
  ]);
  if (refs === null) {
    return null;
  }
  const current = head === null || head === "" ? null : head;
  const held = new Map<string, string>();
  try {
    for (const entry of (await scanWorktrees(path, { git: run })).entries) {
      if (entry.branch !== null && !samePath(entry.path, top)) {
        held.set(entry.branch, entry.path);
      }
    }
  } catch {
    // a repo whose worktrees cannot be listed shows no holders; git itself refuses a held branch
  }
  const names = refs.split(/\r?\n/).filter((line) => line.startsWith(HEADS)).map((line) => line.slice(HEADS.length));
  return {
    path,
    current,
    dirty: status !== null && status.trim() !== "",
    branches: names.map((name) => ({ name, current: name === current, checkedOutIn: name === current ? null : (held.get(name) ?? null) })),
  };
}

export async function branchesList(host: BranchesHost, input: BranchesInput): Promise<BranchesListOutput> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View }));
  const folders = await host.sessionGitFolders(input.sessionId);
  const read = await Promise.all(folders.map(async (folder) => await readRepoBranches(folder, input.run ?? runGitAsync)));
  return { repos: read.flatMap((repo) => (repo === null ? [] : [repo])) };
}

const refusal = (error: unknown): SessionConflict => {
  const text = error instanceof GitError ? error.message : String(error);
  return /overwritten|local changes|unmerged|resolve your current index/i.test(text)
    ? new SessionConflict(AiErrorCode.WorkingTreeDirty, "tracked files have uncommitted changes: commit or stash them first", {})
    : new SessionConflict(AiErrorCode.SwitchBusy, `git could not switch: ${text.split(/\r?\n/)[0] ?? ""}`.trim(), {});
};

export async function branchesSwitch(host: BranchesHost, input: BranchesSwitchInput): Promise<RepoBranches> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run }));
  const run = input.run ?? runGitAsync;
  const folder = (await host.sessionGitFolders(input.sessionId)).find((one) => samePath(one, input.repo));
  if (folder === undefined) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "repo is not a folder of this session", {});
  }
  const key = folder.replace(/\\/g, "/").toLowerCase();
  const turns = await host.listTurns({ caller: input.caller, sessionId: input.sessionId });
  if (switching.has(key) || turns.items.some((turn) => !sessionTurnStateTerminal(turn.state))) {
    throw new SessionConflict(AiErrorCode.SwitchBusy, "a turn of this session runs, or the folder is being switched: wait for it to finish", {});
  }
  switching.add(key);
  try {
    const before = await readRepoBranches(folder, run);
    const target = before?.branches.find((one) => one.name === input.branch);
    if (before === null || target === undefined) {
      throw new SessionNotFound(AiErrorCode.BranchNotFound, `${input.branch} is not a local branch of ${folder}`);
    }
    if (target.current) {
      return before;
    }
    if (target.checkedOutIn !== null) {
      throw new SessionConflict(AiErrorCode.BranchCheckedOutElsewhere, `${input.branch} is checked out in another worktree: ${target.checkedOutIn}`, { path: target.checkedOutIn });
    }
    if (before.dirty) {
      throw new SessionConflict(AiErrorCode.WorkingTreeDirty, "tracked files have uncommitted changes: commit or stash them first", {});
    }
    try {
      // plain `switch`: never `--force`, `--discard-changes`, `-c` or `--detach`; the name was checked against the list
      await run(["switch", target.name], folder, { timeoutMs: TIMEOUT_MS });
    } catch (error) {
      throw refusal(error);
    }
    const after = (await readRepoBranches(folder, run)) ?? before;
    await publishHostEvent(host, EventType.SessionBranchSwitched, input.sessionId, { session_id: input.sessionId, repo: folder, from: before.current, to: after.current });
    return after;
  } finally {
    switching.delete(key);
  }
}
