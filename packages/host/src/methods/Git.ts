import { AiAgent } from "@agent-harness/agent";
import { AiErrorCode, SessionActionErrorCode, isAiCallError } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { GitWorkingTreeChangedPayload } from "@agent-harness/event-bus";
import {
  DiffScope,
  FileChange,
  SyncAction,
  WorkingTreeError,
  WorkingTreeErrorCode,
  commitWorkingTree,
  createBranch,
  discardPaths,
  readWorkingTreeDiff,
  readWorkingTreeStatus,
  samePath,
  stagePaths,
  syncWorkingTree,
  unstagePaths,
} from "@agent-harness/plugin-projects";
import type { GitRunnerLike, IWorkingTreeDiffFile, IWorkingTreeStatus } from "@agent-harness/plugin-projects";

import type { IHost } from "../Host";
import { gitRefusal, isGitRefusal, refuseWhileTurnRuns, resolveGitTarget } from "./Branches";
import type { GitTargetInput, ResolvedGitTarget } from "./Branches";
import { publishHostEvent } from "./Changes";

export type GitHost = Pick<IHost, "tenant" | "withEnv" | "bus" | "listTurns" | "getProject" | "client"> & {
  sessionGitFolders(sessionId: string): Promise<readonly string[]>;
  readonly configuredModel?: string | undefined;
};


type Base = { readonly caller: AiCaller; readonly target: GitTargetInput; readonly run?: GitRunnerLike | undefined };
export type GitStatusInput = Base & { readonly repo?: string | undefined };
export type GitDiffInput = Base & { readonly repo: string; readonly path?: string | undefined; readonly scope: DiffScope };
export type GitPathsInput = Base & { readonly repo: string; readonly paths?: readonly string[] | undefined };
export type GitDiscardInput = Base & { readonly repo: string; readonly paths: readonly string[]; readonly includeUntracked?: boolean | undefined };
export type GitCommitInput = Base & { readonly repo: string; readonly message: string; readonly amend?: boolean | undefined; readonly stageAll?: boolean | undefined };
export type GitSyncInput = Base & { readonly repo: string; readonly action: SyncAction; readonly setUpstream?: boolean | undefined };
export type GitCreateBranchInput = Base & { readonly repo: string; readonly name: string; readonly base?: string | undefined; readonly checkout?: boolean | undefined };
export type GitCommitMessageInput = Base & { readonly repo: string; readonly scope?: "staged" | "all" | undefined };

export type GitRepoStatusOutput = Omit<IWorkingTreeStatus, "treeState"> & { readonly state: IWorkingTreeStatus["treeState"] };
const wireStatus = ({ treeState, ...rest }: IWorkingTreeStatus): GitRepoStatusOutput => ({ ...rest, state: treeState });
export type GitDiffOutput = { readonly files: readonly (IWorkingTreeDiffFile & { readonly from?: string })[] };

export const COMMIT_MESSAGE_DIFF_MAX_BYTES = 32 * 1024;

type Resolved = ResolvedGitTarget;

const resolve = (host: GitHost, input: Base, write: boolean): Promise<Resolved> => resolveGitTarget(host, { caller: input.caller, target: input.target, write });

function folderOf(resolved: Resolved, repo: string): string {
  const folder = resolved.folders.find((one) => samePath(one, repo));
  if (folder === undefined) throw gitRefusal(false, AiErrorCode.InvalidInput, "repo is not a folder of this target");
  return folder;
}

/** A turn of the session may be editing the files: a mutation waits for it. A project target has no turn to ask. */
async function refuseDuringTurn(host: GitHost, input: Base, resolved: Resolved): Promise<void> {
  if (resolved.sessionId !== null) await refuseWhileTurnRuns(host, input.caller, resolved.sessionId);
}

const REFUSED_BY_HELPER: Readonly<Record<WorkingTreeErrorCode, string>> = {
  [WorkingTreeErrorCode.EmptyMessage]: AiErrorCode.InvalidInput,
  [WorkingTreeErrorCode.PathOutsideRepo]: AiErrorCode.InvalidInput,
  [WorkingTreeErrorCode.InvalidBranchName]: AiErrorCode.InvalidInput,
  [WorkingTreeErrorCode.NothingToCommit]: AiErrorCode.NothingToCommit,
};

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof WorkingTreeError) {
      const code = REFUSED_BY_HELPER[error.code];
      throw gitRefusal(code !== AiErrorCode.InvalidInput, code, error.message);
    }
    if (isGitRefusal(error)) throw error;
    const text = error instanceof Error ? error.message : String(error);
    throw gitRefusal(true, AiErrorCode.GitFailed, `git failed: ${text.split(/\r?\n/).find((line) => line.trim() !== "") ?? ""}`.trim());
  }
}

async function announce(host: GitHost, resolved: Resolved, repo: string): Promise<void> {
  const data: GitWorkingTreeChangedPayload = resolved.sessionId === null
    ? { repo, project_id: resolved.projectId ?? "", workspace: resolved.workspace }
    : { repo, session_id: resolved.sessionId };
  await publishHostEvent(host, EventType.GitWorkingTreeChanged, resolved.sessionId ?? resolved.projectId, { ...data });
}

const statusOf = async (folder: string, run: GitRunnerLike | undefined): Promise<GitRepoStatusOutput> => wireStatus(await readWorkingTreeStatus(folder, run === undefined ? {} : { run }));

export async function gitStatus(host: GitHost, input: GitStatusInput): Promise<{ readonly repos: readonly GitRepoStatusOutput[] }> {
  const resolved = await resolve(host, input, false);
  const folders = input.repo === undefined ? resolved.folders : [folderOf(resolved, input.repo)];
  const read = await Promise.all(folders.map(async (folder) => {
    try {
      return await statusOf(folder, input.run);
    } catch {
      return null;
    }
  }));
  return { repos: read.flatMap((one) => (one === null ? [] : [one])) };
}

const WIRE_STATUS: Readonly<Record<FileChange, "added" | "modified" | "deleted" | "renamed">> = {
  [FileChange.Added]: "added",
  [FileChange.Modified]: "modified",
  [FileChange.Deleted]: "deleted",
  [FileChange.Renamed]: "renamed",
  [FileChange.Copied]: "added",
  [FileChange.TypeChanged]: "modified",
  [FileChange.Untracked]: "added",
  [FileChange.Conflicted]: "modified",
};

export async function gitDiff(host: GitHost, input: GitDiffInput): Promise<GitDiffOutput> {
  const resolved = await resolve(host, input, false);
  const folder = folderOf(resolved, input.repo);
  const files = await guarded(() => readWorkingTreeDiff(folder, { scope: input.scope, ...(input.path === undefined ? {} : { path: input.path }), ...(input.run === undefined ? {} : { run: input.run }) }));
  return { files: files.map((file) => ({ ...file, status: WIRE_STATUS[file.status] as never })) };
}

async function mutate<T>(host: GitHost, input: Base & { readonly repo: string }, work: (folder: string) => Promise<T>): Promise<{ readonly folder: string; readonly value: T; readonly resolved: Resolved }> {
  const resolved = await resolve(host, input, true);
  const folder = folderOf(resolved, input.repo);
  await refuseDuringTurn(host, input, resolved);
  const value = await guarded(() => work(folder));
  await announce(host, resolved, folder);
  return { folder, value, resolved };
}

const afterwards = (folder: string, input: Base): Promise<GitRepoStatusOutput> => guarded(() => statusOf(folder, input.run));
const optionsOf = (input: Base) => (input.run === undefined ? {} : { run: input.run });

export async function gitStage(host: GitHost, input: GitPathsInput): Promise<GitRepoStatusOutput> {
  const { folder } = await mutate(host, input, (dir) => stagePaths(dir, { ...optionsOf(input), ...(input.paths === undefined ? {} : { paths: input.paths }) }));
  return await afterwards(folder, input);
}

export async function gitUnstage(host: GitHost, input: GitPathsInput): Promise<GitRepoStatusOutput> {
  const { folder } = await mutate(host, input, (dir) => unstagePaths(dir, { ...optionsOf(input), ...(input.paths === undefined ? {} : { paths: input.paths }) }));
  return await afterwards(folder, input);
}

export async function gitDiscard(host: GitHost, input: GitDiscardInput): Promise<GitRepoStatusOutput> {
  const { folder } = await mutate(host, input, (dir) => discardPaths(dir, { ...optionsOf(input), paths: input.paths, ...(input.includeUntracked === undefined ? {} : { includeUntracked: input.includeUntracked }) }));
  return await afterwards(folder, input);
}

export async function gitCommit(host: GitHost, input: GitCommitInput): Promise<{ readonly sha: string; readonly subject: string; readonly status: GitRepoStatusOutput }> {
  const { folder, value } = await mutate(host, input, (dir) => commitWorkingTree(dir, { ...optionsOf(input), message: input.message, ...(input.amend === undefined ? {} : { amend: input.amend }), ...(input.stageAll === undefined ? {} : { stageAll: input.stageAll }) }));
  return { sha: value.sha, subject: value.subject, status: await afterwards(folder, input) };
}

export async function gitSync(host: GitHost, input: GitSyncInput): Promise<GitRepoStatusOutput> {
  const resolved = await resolve(host, input, true);
  const folder = folderOf(resolved, input.repo);
  if (input.action === SyncAction.Pull) await refuseDuringTurn(host, input, resolved);
  await guarded(() => syncWorkingTree(folder, { ...optionsOf(input), action: input.action, ...(input.setUpstream === undefined ? {} : { setUpstream: input.setUpstream }) }));
  await announce(host, resolved, folder);
  return await afterwards(folder, input);
}

export async function gitCreateBranch(host: GitHost, input: GitCreateBranchInput): Promise<GitRepoStatusOutput> {
  const resolved = await resolve(host, input, true);
  const folder = folderOf(resolved, input.repo);
  const checkout = input.checkout !== false;
  if (checkout) await refuseDuringTurn(host, input, resolved);
  const before = (await afterwards(folder, input)).branch;
  await guarded(() => createBranch(folder, { ...optionsOf(input), name: input.name, ...(input.base === undefined ? {} : { base: input.base }), checkout }));
  if (checkout) {
    const data = { repo: folder, from: before, to: input.name };
    if (resolved.sessionId === null) await publishHostEvent(host, EventType.ProjectBranchSwitched, resolved.projectId, { ...data, project_id: resolved.projectId, workspace: resolved.workspace });
    else await publishHostEvent(host, EventType.SessionBranchSwitched, resolved.sessionId, { ...data, session_id: resolved.sessionId });
  }
  return await afterwards(folder, input);
}

async function modelAddress(host: GitHost): Promise<string | null> {
  if (host.configuredModel !== undefined && host.configuredModel !== "") return host.configuredModel;
  for (const provider of await host.client.catalogue.providers()) {
    if (!provider.enabled) continue;
    for (const model of await host.client.catalogue.providerModels(provider.id)) {
      if (model.enabled) return `${provider.id}:${model.id}`;
    }
  }
  return null;
}

function diffText(files: readonly IWorkingTreeDiffFile[]): string {
  let text = "";
  for (const file of files) {
    text += `--- ${file.path} (${file.status})\n`;
    if (file.binary) text += "(binary file)\n";
    for (const hunk of file.hunks) {
      text += `${hunk.header}\n`;
      for (const line of hunk.lines) text += `${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}${line.text}\n`;
      if (text.length > COMMIT_MESSAGE_DIFF_MAX_BYTES) return text.slice(0, COMMIT_MESSAGE_DIFF_MAX_BYTES);
    }
  }
  return text;
}

export async function gitCommitMessage(host: GitHost, input: GitCommitMessageInput): Promise<{ readonly message: string }> {
  const resolved = await resolve(host, input, true);
  const folder = folderOf(resolved, input.repo);
  const scope = input.scope === "all" ? DiffScope.All : DiffScope.Staged;
  const files = await guarded(() => readWorkingTreeDiff(folder, { scope, ...optionsOf(input) }));
  const diff = diffText(files);
  if (diff.trim() === "") throw gitRefusal(true, AiErrorCode.NothingToCommit, "there is no diff to describe");
  const address = await modelAddress(host);
  if (address === null) throw gitRefusal(false, AiErrorCode.NoModelConfigured, "no model is configured to write a commit message");
  const agent = new AiAgent("git-commit-message", { model: address, client: host.client, tools: [] });
  const answered = await agent.commitSummary(diff);
  if (isAiCallError(answered)) throw gitRefusal(false, SessionActionErrorCode.OperationFailed, answered.message);
  return { message: answered.text };
}

