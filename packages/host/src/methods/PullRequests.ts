import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { GitWorkingTreeChangedPayload } from "@agent-harness/event-bus";
import { ForgeError, GhCliForgeAdapter, samePath } from "@agent-harness/plugin-projects";
import type { ForgeAdapter, IPr, IPrCheck, IPrThread, PrCurrent, PrDetail, PrMergeMethod } from "@agent-harness/plugin-projects";

import { gitRefusal, isGitRefusal, refuseWhileTurnRuns, resolveGitTarget } from "./Branches";
import type { GitTargetInput, ResolvedGitTarget } from "./Branches";
import { publishHostEvent } from "./Changes";
import type { GitHost } from "./Git";

type Base = { readonly caller: AiCaller; readonly target: GitTargetInput; readonly repo: string; readonly forge?: ForgeAdapter | undefined };
export type GitPrBase = Base;
export type GitPrNumberInput = Base & { readonly prNumber: number };
export type GitPrCreateInput = Base & { readonly title: string; readonly body: string; readonly base?: string | undefined; readonly draft?: boolean | undefined };
export type GitPrMergeInput = GitPrNumberInput & { readonly method: PrMergeMethod; readonly deleteBranch?: boolean | undefined };
export type GitPrCommentInput = GitPrNumberInput & { readonly body: string; readonly replyToThreadId?: string | undefined };
export type GitPrResolveInput = GitPrNumberInput & { readonly threadId: string; readonly resolved: boolean };
export type GitPrOk = { readonly ok: true };

let shared: ForgeAdapter | undefined;
const forgeOf = (input: Base): ForgeAdapter => input.forge ?? (shared ??= new GhCliForgeAdapter());

async function open(host: GitHost, input: Base, write: boolean): Promise<{ readonly resolved: ResolvedGitTarget; readonly folder: string }> {
  const resolved = await resolveGitTarget(host, { caller: input.caller, target: input.target, write });
  const folder = resolved.folders.find((one) => samePath(one, input.repo));
  if (folder === undefined) throw gitRefusal(false, AiErrorCode.InvalidInput, "repo is not a folder of this target");
  if (write && resolved.sessionId !== null) await refuseWhileTurnRuns(host, input.caller, resolved.sessionId);
  return { resolved, folder };
}

async function forged<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isGitRefusal(error)) throw error;
    const text = error instanceof ForgeError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
    throw gitRefusal(true, AiErrorCode.GitFailed, `forge failed: ${text.split(/\r?\n/).find((line) => line.trim() !== "") ?? ""}`.trim());
  }
}

async function announce(host: GitHost, resolved: ResolvedGitTarget, repo: string): Promise<void> {
  const data: GitWorkingTreeChangedPayload = resolved.sessionId === null
    ? { repo, project_id: resolved.projectId ?? "", workspace: resolved.workspace }
    : { repo, session_id: resolved.sessionId };
  await publishHostEvent(host, EventType.GitWorkingTreeChanged, resolved.sessionId ?? resolved.projectId, { ...data });
}

export async function gitPrCurrent(host: GitHost, input: GitPrBase): Promise<PrCurrent> {
  const { folder } = await open(host, input, false);
  return await forged(() => forgeOf(input).currentPr(folder));
}

export async function gitPrChecks(host: GitHost, input: GitPrNumberInput): Promise<{ readonly checks: readonly IPrCheck[] }> {
  const { folder } = await open(host, input, false);
  return { checks: await forged(() => forgeOf(input).listChecks(folder, input.prNumber)) };
}

export async function gitPrDetail(host: GitHost, input: GitPrNumberInput): Promise<PrDetail> {
  const { folder } = await open(host, input, false);
  return await forged(() => forgeOf(input).prDetail(folder, input.prNumber));
}

export async function gitPrComments(host: GitHost, input: GitPrNumberInput): Promise<{ readonly threads: readonly IPrThread[] }> {
  const { folder } = await open(host, input, false);
  return { threads: await forged(() => forgeOf(input).listComments(folder, input.prNumber)) };
}

export async function gitPrCreate(host: GitHost, input: GitPrCreateInput): Promise<IPr> {
  const { resolved, folder } = await open(host, input, true);
  const pr = await forged(() => forgeOf(input).createPr(folder, { title: input.title, body: input.body, ...(input.base === undefined ? {} : { base: input.base }), ...(input.draft === undefined ? {} : { draft: input.draft }) }));
  await announce(host, resolved, folder);
  return pr;
}

export async function gitPrUpdateBranch(host: GitHost, input: GitPrNumberInput): Promise<GitPrOk> {
  const { resolved, folder } = await open(host, input, true);
  await forged(() => forgeOf(input).updateBranch(folder, input.prNumber));
  await announce(host, resolved, folder);
  return { ok: true };
}

export async function gitPrMerge(host: GitHost, input: GitPrMergeInput): Promise<GitPrOk> {
  const { resolved, folder } = await open(host, input, true);
  await forged(() => forgeOf(input).mergePr(folder, { number: input.prNumber, method: input.method, ...(input.deleteBranch === undefined ? {} : { deleteBranch: input.deleteBranch }) }));
  await announce(host, resolved, folder);
  return { ok: true };
}

export async function gitPrComment(host: GitHost, input: GitPrCommentInput): Promise<GitPrOk> {
  const { folder } = await open(host, input, true);
  await forged(() => forgeOf(input).postComment(folder, { number: input.prNumber, body: input.body, ...(input.replyToThreadId === undefined ? {} : { replyToThreadId: input.replyToThreadId }) }));
  return { ok: true };
}

export async function gitPrResolveThread(host: GitHost, input: GitPrResolveInput): Promise<GitPrOk> {
  const { folder } = await open(host, input, true);
  await forged(() => forgeOf(input).resolveThread(folder, input.threadId, input.resolved));
  return { ok: true };
}
