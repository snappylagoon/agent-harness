
import { existsSync } from "node:fs";
import { join } from "node:path";

import { projectFolder } from "@agent-harness/agent";
import { AiErrorCode, ProjectRepoKind } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { GitError, GitPriority, runGitAsync, withPriority, samePath, scanWorktrees } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { ProjectAction, SessionAction, SessionConflict, SessionForbidden, SessionNotFound, SessionRefused, loadSession, projectAllowed, withProjectPeople, workspaceFolderName } from "@agent-harness/sessions/services";
import { sessionTurnStateTerminal } from "@agent-harness/sessions";

import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";

const interactive = (run?: GitRunnerLike): GitRunnerLike => withPriority(run ?? runGitAsync, GitPriority.Interactive);

export type BranchesHost = Pick<IHost, "tenant" | "withEnv" | "bus" | "listTurns"> & {
  sessionGitFolders(sessionId: string): Promise<readonly string[]>;
};

export type ProjectBranchesHost = Pick<IHost, "tenant" | "withEnv" | "bus" | "getProject">;

export type BranchEntry = { readonly name: string; readonly current: boolean; readonly checkedOutIn: string | null };
export type RepoBranches = { readonly path: string; readonly current: string | null; readonly dirty: boolean; readonly branches: readonly BranchEntry[] };
export type BranchesListOutput = { readonly repos: readonly RepoBranches[] };

export type BranchesInput = { readonly caller: AiCaller; readonly sessionId: string; readonly run?: GitRunnerLike | undefined };
export type BranchesSwitchInput = BranchesInput & { readonly repo: string; readonly branch: string };
export type ProjectBranchesInput = { readonly caller: AiCaller; readonly projectId: string; readonly workspace?: string | undefined; readonly run?: GitRunnerLike | undefined };
export type ProjectBranchesSwitchInput = ProjectBranchesInput & { readonly repo: string; readonly branch: string };

const TIMEOUT_MS = 20_000;
const HEADS = "refs/heads/";

const switching = new Set<string>();

async function ask(run: GitRunnerLike, repo: string, args: readonly string[]): Promise<string | null> {
  try {
    return await run(args, repo, { timeoutMs: TIMEOUT_MS });
  } catch {
    return null;
  }
}

export async function readRepoBranches(path: string, run: GitRunnerLike = interactive()): Promise<RepoBranches | null> {
  const top = await ask(run, path, ["rev-parse", "--show-toplevel"]);
  if (top === null || top === "") {
    return null;
  }
  const [head, refs, status] = await Promise.all([
    ask(run, path, ["symbolic-ref", "--short", "-q", "HEAD"]),
    ask(run, path, ["for-each-ref", "--format=%(refname)", HEADS]),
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
  const read = await Promise.all(folders.map(async (folder) => await readRepoBranches(folder, interactive(input.run))));
  return { repos: read.flatMap((repo) => (repo === null ? [] : [repo])) };
}

export type BranchHistory = { readonly repos: readonly {
  readonly path: string;
  readonly branch: string | null;
  readonly commits: readonly {
    readonly id: string;
    readonly parentIds: readonly string[];
    readonly subject: string;
    readonly author: string;
    readonly committedAt: string;
  }[];
}[] };

async function readHistory(folders: readonly string[], run: GitRunnerLike): Promise<BranchHistory> {
  const repos = await Promise.all(folders.map(async (path) => {
    if (await ask(run, path, ["rev-parse", "--show-toplevel"]) === null) return null;
    const branch = await ask(run, path, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const head = await ask(run, path, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head === null) return { path, branch, commits: [] };
    const log = await run(["log", "--no-show-signature", "--no-notes", "--topo-order", "-z", "-n", "50", "--format=%H%x00%P%x00%s%x00%an%x00%cI", head, "--"], path, { timeoutMs: TIMEOUT_MS, raw: true });
    const fields = log.split("\0");
    const commits = [];
    for (let offset = 0; offset + 4 < fields.length; offset += 5) {
      const [id, parents, subject, author, date] = fields.slice(offset, offset + 5);
      if (id === undefined || parents === undefined || subject === undefined || author === undefined || date === undefined) break;
      commits.push({ id, parentIds: parents.split(" ").filter(Boolean), subject, author, committedAt: new Date(date).toISOString() });
    }
    return { path, branch, commits };
  }));
  return { repos: repos.filter((repo) => repo !== null) };
}

export async function branchesHistory(host: BranchesHost, input: BranchesInput): Promise<BranchHistory> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View }));
  return await readHistory(await host.sessionGitFolders(input.sessionId), interactive(input.run));
}

const refusal = (error: unknown): SessionConflict => {
  const text = error instanceof GitError ? error.message : String(error);
  return /overwritten|local changes|unmerged|resolve your current index/i.test(text)
    ? new SessionConflict(AiErrorCode.WorkingTreeDirty, "tracked files have uncommitted changes: commit or stash them first", {})
    : new SessionConflict(AiErrorCode.SwitchBusy, `git could not switch: ${text.split(/\r?\n/)[0] ?? ""}`.trim(), {});
};

async function performSwitch(folder: string, branch: string, run: GitRunnerLike): Promise<{ readonly changed: boolean; readonly before: RepoBranches; readonly after: RepoBranches }> {
  const key = folder.replace(/\\/g, "/").toLowerCase();
  switching.add(key);
  try {
    const before = await readRepoBranches(folder, run);
    const target = before?.branches.find((one) => one.name === branch);
    if (before === null || target === undefined) {
      throw new SessionNotFound(AiErrorCode.BranchNotFound, `${branch} is not a local branch of ${folder}`);
    }
    if (target.current) {
      return { changed: false, before, after: before };
    }
    if (target.checkedOutIn !== null) {
      throw new SessionConflict(AiErrorCode.BranchCheckedOutElsewhere, `${branch} is checked out in another worktree: ${target.checkedOutIn}`, { path: target.checkedOutIn });
    }
    if (before.dirty) {
      throw new SessionConflict(AiErrorCode.WorkingTreeDirty, "tracked files have uncommitted changes: commit or stash them first", {});
    }
    try {
      await run(["switch", target.name], folder, { timeoutMs: TIMEOUT_MS });
    } catch (error) {
      throw refusal(error);
    }
    const after = (await readRepoBranches(folder, run)) ?? before;
    return { changed: true, before, after };
  } finally {
    switching.delete(key);
  }
}

export async function branchesSwitch(host: BranchesHost, input: BranchesSwitchInput): Promise<RepoBranches> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run }));
  const run = interactive(input.run);
  const folder = (await host.sessionGitFolders(input.sessionId)).find((one) => samePath(one, input.repo));
  if (folder === undefined) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "repo is not a folder of this session", {});
  }
  const key = folder.replace(/\\/g, "/").toLowerCase();
  const turns = await host.listTurns({ caller: input.caller, sessionId: input.sessionId });
  if (switching.has(key) || turns.items.some((turn) => !sessionTurnStateTerminal(turn.state))) {
    throw new SessionConflict(AiErrorCode.SwitchBusy, "a turn of this session runs, or the folder is being switched: wait for it to finish", {});
  }
  const { changed, before, after } = await performSwitch(folder, input.branch, run);
  if (changed) {
    await publishHostEvent(host, EventType.SessionBranchSwitched, input.sessionId, { session_id: input.sessionId, repo: folder, from: before.current, to: after.current });
  }
  return after;
}

export async function resolveProjectGitFolders(
  host: ProjectBranchesHost,
  input: { readonly caller: AiCaller; readonly projectId: string; readonly workspace?: string | undefined; readonly action: ProjectAction },
): Promise<{ readonly projectId: string; readonly workspace: string | null; readonly folders: readonly string[] }> {
  const { project, repos } = await host.getProject({ caller: input.caller, projectId: input.projectId });
  if (input.action === ProjectAction.Admin) {
    const allowed = await host.withEnv(async (env) => projectAllowed(withProjectPeople(env.access, await env.uow.projectPeople.list(project.id), host.tenant), input.caller, project, ProjectAction.Admin));
    if (!allowed) {
      throw new SessionForbidden(AiErrorCode.ProjectForbidden, "Caller may not modify this project");
    }
  }
  if (input.workspace !== undefined) {
    const name = workspaceFolderName(input.workspace);
    const folder = projectFolder({ projectRoot: project.rootPath, workspace: name });
    if (!existsSync(folder)) {
      throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${name}' in this project`);
    }
    const folders = repos.flatMap((repo) => {
      if (repo.kind !== ProjectRepoKind.Git) return [];
      const tree = join(folder, repo.name);
      return existsSync(tree) ? [tree] : [];
    });
    return { projectId: project.id, workspace: name, folders };
  }
  const gitRepos = repos.flatMap((repo) => (repo.kind === ProjectRepoKind.Git ? [repo.path] : []));
  const rootIsRepo = existsSync(join(project.rootPath, ".git")) && !gitRepos.some((repo) => samePath(repo, project.rootPath));
  return { projectId: project.id, workspace: null, folders: rootIsRepo ? [project.rootPath, ...gitRepos] : gitRepos };
}

export async function projectBranchesList(host: ProjectBranchesHost, input: ProjectBranchesInput): Promise<BranchesListOutput> {
  const { folders } = await resolveProjectGitFolders(host, { caller: input.caller, projectId: input.projectId, workspace: input.workspace, action: ProjectAction.View });
  const read = await Promise.all(folders.map(async (folder) => await readRepoBranches(folder, interactive(input.run))));
  return { repos: read.flatMap((repo) => (repo === null ? [] : [repo])) };
}

export async function projectBranchesHistory(host: ProjectBranchesHost, input: ProjectBranchesInput): Promise<BranchHistory> {
  const { folders } = await resolveProjectGitFolders(host, { caller: input.caller, projectId: input.projectId, workspace: input.workspace, action: ProjectAction.View });
  return await readHistory(folders, interactive(input.run));
}

export async function projectBranchesSwitch(host: ProjectBranchesHost, input: ProjectBranchesSwitchInput): Promise<RepoBranches> {
  const { projectId, workspace, folders } = await resolveProjectGitFolders(host, { caller: input.caller, projectId: input.projectId, workspace: input.workspace, action: ProjectAction.Admin });
  const run = interactive(input.run);
  const folder = folders.find((one) => samePath(one, input.repo));
  if (folder === undefined) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "repo is not a folder of this project", {});
  }
  const key = folder.replace(/\\/g, "/").toLowerCase();
  if (switching.has(key)) {
    throw new SessionConflict(AiErrorCode.SwitchBusy, "the folder is being switched: wait for it to finish", {});
  }
  const { changed, before, after } = await performSwitch(folder, input.branch, run);
  if (changed) {
    await publishHostEvent(host, EventType.ProjectBranchSwitched, projectId, { project_id: projectId, workspace, repo: folder, from: before.current, to: after.current });
  }
  return after;
}

/** Whose git folders: one session's, or a project's root repos or one task folder. */
export type GitTargetInput = { readonly sessionId: string } | { readonly projectId: string; readonly workspace?: string | undefined };

export type ResolvedGitTarget = { readonly folders: readonly string[]; readonly sessionId: string | null; readonly projectId: string | null; readonly workspace: string | null };

/** The git folders of a target, after the caller's access is checked (a change needs more than a view). */
export async function resolveGitTarget(host: BranchesHost & ProjectBranchesHost, input: { readonly caller: AiCaller; readonly target: GitTargetInput; readonly write: boolean }): Promise<ResolvedGitTarget> {
  if ("sessionId" in input.target) {
    const sessionId = input.target.sessionId;
    await host.withEnv(async (env) => await loadSession(env, sessionId, input.caller, { action: input.write ? SessionAction.Run : SessionAction.View }));
    return { folders: await host.sessionGitFolders(sessionId), sessionId, projectId: null, workspace: null };
  }
  const found = await resolveProjectGitFolders(host, { caller: input.caller, projectId: input.target.projectId, workspace: input.target.workspace, action: input.write ? ProjectAction.Admin : ProjectAction.View });
  return { folders: found.folders, sessionId: null, projectId: found.projectId, workspace: found.workspace };
}

/** A request refusal of a git call: a conflict (409) or a refused input (422). */
export const gitRefusal = (conflict: boolean, code: string, message: string): Error => (conflict ? new SessionConflict(code, message, {}) : new SessionRefused(code, message, {}));
export const isGitRefusal = (error: unknown): boolean => error instanceof SessionConflict || error instanceof SessionRefused;

/** A mutation waits for the turns of the session: they may be editing the files. */
export async function refuseWhileTurnRuns(host: BranchesHost, caller: AiCaller, sessionId: string): Promise<void> {
  const turns = await host.listTurns({ caller, sessionId });
  if (turns.items.some((turn) => !sessionTurnStateTerminal(turn.state))) {
    throw new SessionConflict(AiErrorCode.TurnInProgress, "a turn of this session runs: wait for it to finish", {});
  }
}
