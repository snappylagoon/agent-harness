import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";

// The local git branches of the repos a session reaches, and the switch of one repo to another branch (docs/BRANCHES.md).

const str = z.string();
const BRANCHES = `${HARNESS_PREFIX}/sessions/{session_id}/branches`;

/** One local branch of a repo. */
export const BranchEntry = z.object({
  name: str,
  current: z.boolean().meta({ description: "True for the branch this folder has checked out" }),
  checked_out_in: str.nullable().meta({ description: "The path of the OTHER worktree that holds the branch; null when none does (also for the current branch of this folder)" }),
});

/** One repo of the session: the folder, its branch (null on a detached head), whether tracked files changed, and its local branches. */
export const RepoBranches = z.object({
  path: str.meta({ description: "The folder, as the session reaches it" }),
  current: str.nullable().meta({ description: "The checked out branch; null on a detached head" }),
  dirty: z.boolean().meta({ description: "True when a tracked file has uncommitted changes (a switch is refused then)" }),
  branches: z.array(BranchEntry),
});

export const branches = methodsOf([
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
]);
