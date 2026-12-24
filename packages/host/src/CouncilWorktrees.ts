import { HARNESS_NAME, ProjectRepoKind } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { MemberIsolation, type CouncilInvocation } from "@agent-harness/plugin-council";
import { GitPriority, runGitAsync } from "@agent-harness/plugin-projects";
import { workspaceFolderName } from "@agent-harness/sessions/services";

import type { SessionEnv } from "@agent-harness/sessions/services";
import type { IHost } from "./Host";
import { loadBinding } from "./ProjectBinding";

export const COUNCIL_CHANGED_FILES_LIMIT = 200;
const RUN_PREFIX_LENGTH = 8;

export const SHARED_NO_GIT_WARNING = "Shared workspace: no git repository, members can overwrite each other.";
export const SHARED_OPTION_WARNING = "Shared workspace: isolation is shared, members can overwrite each other.";
export const SHARED_NATIVE_WARNING = "Shared workspace: a native harness works in the session workspace, members can overwrite each other.";

/** Decision for one member: its own task folder (worktree set), or the shared workspace (with an optional note). */
export type MemberWorktreePlan =
  | { readonly kind: "worktree"; readonly projectId: string; readonly folder: string }
  | { readonly kind: "shared"; readonly warning?: string };

type Created = { readonly caller: AiCaller; readonly projectId: string; readonly name: string };

// Folders this module created, per council run. Release removes only these.
const created = new Map<string, Set<string>>();
const folders = new Map<string, Created>();
const keyOf = (runId: string, projectId: string, name: string): string => `${runId}\u0000${projectId}\u0000${name}`;

/** The member index of a call id of the form `${runId}:member:${index}`; 0 when absent. */
export function memberIndexOf(callId: string | undefined): number {
  const index = Number(/:member:(\d+)$/.exec(callId ?? "")?.[1] ?? 0);
  return Number.isInteger(index) ? index : 0;
}

export function memberFolderName(runId: string, index: number): string {
  const slug = runId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, RUN_PREFIX_LENGTH) || "run";
  return workspaceFolderName(`council-${slug}-m${index}`);
}

export async function memberWorktreePlan(host: IHost, input: Pick<CouncilInvocation, "runId" | "origin" | "member" | "readOnly" | "isolation" | "callId">, held?: SessionEnv): Promise<MemberWorktreePlan> {
  if (input.readOnly ?? false) return { kind: "shared" };
  if (input.isolation === MemberIsolation.Shared) return { kind: "shared", warning: SHARED_OPTION_WARNING };
  if ((input.member.harness ?? HARNESS_NAME) !== HARNESS_NAME) return { kind: "shared", warning: SHARED_NATIVE_WARNING };
  const read = async (env: SessionEnv) => {
    const parent = await env.uow.sessions.get(input.origin.sessionId);
    return parent === null ? null : await loadBinding(env.uow, parent);
  };
  // A caller that already holds a unit passes its env: a second lease in the same flow would wait for itself.
  const binding = held !== undefined ? await read(held) : await host.withReadEnv(read, "council.worktree.plan");
  if (binding === null || !binding.repos.some((repo) => repo.kind === ProjectRepoKind.Git)) return { kind: "shared", warning: SHARED_NO_GIT_WARNING };
  return { kind: "worktree", projectId: binding.projectId, folder: memberFolderName(input.runId, memberIndexOf(input.callId)) };
}

/** Remember a folder the runner is about to create for this run. */
export function recordCouncilWorktree(runId: string, caller: AiCaller, projectId: string, name: string): void {
  const key = keyOf(runId, projectId, name);
  const set = created.get(runId) ?? new Set<string>();
  set.add(key);
  created.set(runId, set);
  folders.set(key, { caller, projectId, name });
}

/** Remove the worktrees this module created for a run. Idempotent. The git branches stay unless git reports them merged. */
export async function releaseCouncilWorktrees(host: IHost, runId: string): Promise<void> {
  const keys = created.get(runId);
  created.delete(runId);
  for (const key of keys ?? []) {
    const one = folders.get(key);
    folders.delete(key);
    if (one === undefined) continue;
    try {
      await host.removeProjectWorkspace({ caller: one.caller, projectId: one.projectId, name: one.name, force: true });
    } catch (error) {
      console.warn(`Council worktree ${one.name} was not removed`, error);
    }
  }
}

/** Files changed in the git worktrees of a member's child session, prefixed by the repo name when there is more than one. */
export async function changedFilesOf(host: IHost, childSessionId: string): Promise<string[]> {
  const repos = await host.withReadEnv(async (env) => {
    const child = await env.uow.sessions.get(childSessionId);
    const binding = child === null ? null : await loadBinding(env.uow, child);
    return binding === null ? [] : binding.repos.flatMap((repo) => repo.kind === ProjectRepoKind.Git && repo.worktree != null ? [{ name: repo.name, worktree: repo.worktree }] : []);
  }, "council.worktree.changes");
  const files: string[] = [];
  for (const repo of repos) {
    let out: string;
    try {
      out = await runGitAsync(["status", "--porcelain", "-z", "--untracked-files=all"], repo.worktree, { raw: true, priority: GitPriority.Background });
    } catch {
      continue;
    }
    const entries = out.split("\0");
    for (let at = 0; at < entries.length; at++) {
      const entry = entries[at] ?? "";
      if (entry.length < 4) continue;
      // A rename or copy is followed by its source path: skip it.
      if (entry[0] === "R" || entry[0] === "C") at++;
      const path = entry.slice(3);
      files.push(repos.length > 1 ? `${repo.name}/${path}` : path);
    }
  }
  return files.slice(0, COUNCIL_CHANGED_FILES_LIMIT);
}
