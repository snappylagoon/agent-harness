import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, IsoInstant } from "../wire/Primitives";


const str = z.string();
const BRANCHES = `${HARNESS_PREFIX}/sessions/{session_id}/branches`;
const PROJECT_BRANCHES = `${HARNESS_PREFIX}/projects/{project_id}/branches`;
const projectId = Id.meta({ description: "The project's id or its slug" });
const workspaceName = str.min(1).meta({ description: "A task folder name; omit for the project root repos" });

export const BranchEntry = z.object({
  name: str,
  current: z.boolean().meta({ description: "True for the branch this folder has checked out" }),
  checked_out_in: str.nullable().meta({ description: "The path of the OTHER worktree that holds the branch; null when none does (also for the current branch of this folder)" }),
});

export const RepoBranches = z.object({
  path: str.meta({ description: "The folder, as the session reaches it" }),
  current: str.nullable().meta({ description: "The checked out branch; null on a detached head" }),
  dirty: z.boolean().meta({ description: "True when a tracked file has uncommitted changes (a switch is refused then)" }),
  branches: z.array(BranchEntry),
});

export const BranchHistory = z.object({ repos: z.array(z.object({
  path: str,
  branch: str.nullable(),
  commits: z.array(z.object({
    id: str, parent_ids: z.array(str), subject: str, author: str, committed_at: IsoInstant,
  })),
})) });

export const branches = methodsOf([
  defineMethod({
    method: "sessions.branches.history",
    transport: "rest",
    rest: { verb: "GET", route: `${BRANCHES}/history`, status: 200 },
    summary: "The latest 50 commits reachable from HEAD in each Git checkout of a session, in topological order",
    params: z.strictObject({ session_id: Id }),
    result: BranchHistory,
    errors: ["session_not_found", "session_forbidden"],
    scope: Scope.SessionsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.branches.list",
    transport: "rest",
    rest: { verb: "GET", route: BRANCHES, status: 200 },
    summary: "The local git branches of each repo folder the session reaches, with the checked out one, whether tracked files are dirty, and the worktree that holds a branch when it is not this folder",
    params: z.strictObject({ session_id: Id }),
    result: z.object({ repos: z.array(RepoBranches) }),
    errors: ["session_not_found", "session_forbidden"],
    scope: Scope.SessionsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.branches.switch",
    transport: "rest",
    rest: { verb: "POST", route: `${BRANCHES}/switch`, status: 200 },
    summary: "Switch one repo folder of the session to a local branch with `git switch` (never forced): refused `working_tree_dirty` when tracked files changed, `branch_checked_out_elsewhere` when another worktree holds it, `branch_not_found`, `switch_busy` while a turn of the session runs; `repo` must be one of the session's folders",
    params: z.strictObject({ session_id: Id, repo: str.min(1).meta({ description: "A folder from `sessions.branches.list` (its `path`)" }), branch: str.min(1).meta({ description: "A local branch name" }) }),
    result: RepoBranches,
    errors: ["session_not_found", "session_forbidden", "branch_not_found", "branch_checked_out_elsewhere", "working_tree_dirty", "switch_busy", "invalid_input"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "projects.branches.list",
    transport: "rest",
    rest: { verb: "GET", route: PROJECT_BRANCHES, status: 200 },
    summary: "The local git branches of each repo folder of a project (its root repos, or the worktrees of one task folder), with the checked out one, whether tracked files are dirty, and the worktree that holds a branch when it is not this folder",
    params: z.strictObject({ project_id: projectId, workspace: workspaceName.optional() }),
    result: z.object({ repos: z.array(RepoBranches) }),
    errors: ["project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found"],
    scope: Scope.ProjectsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "projects.branches.history",
    transport: "rest",
    rest: { verb: "GET", route: `${PROJECT_BRANCHES}/history`, status: 200 },
    summary: "The latest 50 commits reachable from HEAD in each Git checkout of a project (its root repos, or the worktrees of one task folder), in topological order",
    params: z.strictObject({ project_id: projectId, workspace: workspaceName.optional() }),
    result: BranchHistory,
    errors: ["project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found"],
    scope: Scope.ProjectsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "projects.branches.switch",
    transport: "rest",
    rest: { verb: "POST", route: `${PROJECT_BRANCHES}/switch`, status: 200 },
    summary: "Switch one repo folder of a project (its root repos, or the worktrees of one task folder) to a local branch with `git switch` (never forced): refused `working_tree_dirty` when tracked files changed, `branch_checked_out_elsewhere` when another worktree holds it, `branch_not_found`, `switch_busy` while another switch of the folder runs; `repo` must be one of the project's folders",
    params: z.strictObject({
      project_id: projectId,
      workspace: workspaceName.optional(),
      repo: str.min(1).meta({ description: "A folder from `projects.branches.list` (its `path`)" }),
      branch: str.min(1).meta({ description: "A local branch name" }),
    }),
    result: RepoBranches,
    errors: ["project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found", "branch_not_found", "branch_checked_out_elsewhere", "working_tree_dirty", "switch_busy", "invalid_input"],
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
