import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";
import { TurnChangeDiffFile } from "./TurnChanges";

const str = z.string();
const count = z.number().int().nonnegative();
const GIT = `${HARNESS_PREFIX}/git`;

export const GitTarget = z.union([
  z.strictObject({ session_id: Id.meta({ description: "A session: its git folders" }) }),
  z.strictObject({
    project_id: Id.meta({ description: "A project's id or its slug" }),
    workspace: str.min(1).optional().meta({ description: "A task folder name; omit for the project root repos" }),
  }),
]).meta({ description: "Whose git folders: one session's, or a project's (its root repos or one task folder)" });

const repo = str.min(1).meta({ description: "One of the folders of the target (the `path` of `git.status`)" });
const paths = z.array(str.min(1)).optional().meta({ description: "Paths relative to the repo; omit for all changes" });

export const GitFileChange = z.enum(["added", "modified", "deleted", "renamed", "copied", "type_changed", "untracked", "conflicted"]);

export const GitFileStatus = z.object({
  path: str,
  old_path: str.optional().meta({ description: "The old path of a rename" }),
  staged_status: GitFileChange.nullable().meta({ description: "The change in the index; null when none" }),
  unstaged_status: GitFileChange.nullable().meta({ description: "The change in the working tree; null when none" }),
  added: count.meta({ description: "Lines added against HEAD; 0 for a binary file" }),
  removed: count.meta({ description: "Lines removed against HEAD; 0 for a binary file" }),
  binary: z.boolean(),
});

export const GitRepoStatus = z.object({
  path: str.meta({ description: "The folder, as the target reaches it" }),
  branch: str.nullable().meta({ description: "The checked out branch; null on a detached head" }),
  detached: z.boolean(),
  upstream: z.object({ name: str, ahead: count, behind: count }).nullable(),
  merge_base: z.object({ ref: str, behind_base: count.nullable() }).nullable(),
  state: z.enum(["clean", "dirty", "merging", "rebasing", "cherry_picking"]),
  files: z.array(GitFileStatus).meta({ description: "At most 500 files" }),
  truncated: z.boolean(),
  omitted: count,
});

export const GitStatusResult = z.object({ repos: z.array(GitRepoStatus) });

const GIT_ERRORS = ["session_not_found", "session_forbidden", "project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found", "invalid_input"] as const;
const MUTATE_ERRORS = [...GIT_ERRORS, "turn_in_progress", "git_failed"] as const;

const post = (route: string) => ({ verb: "POST", route: `${GIT}/${route}`, status: 200 }) as const;

export const git = methodsOf([
  defineMethod({
    method: "git.status",
    transport: "rest",
    rest: post("status"),
    summary: "The working tree of each git folder of a target (a session, or a project root or task folder): branch, upstream, state and the changed files with their staged and unstaged status (at most 500, then `truncated`); at most two git calls per repo",
    params: z.strictObject({ target: GitTarget, repo: repo.optional().meta({ description: "Only this folder; omit for all" }) }),
    result: GitStatusResult,
    errors: GIT_ERRORS,
    scope: Scope.ProjectsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "git.diff",
    transport: "rest",
    rest: post("diff"),
    summary: "The parsed unified diff of one repo folder (or one `path`): `unstaged`, `staged` or `all` against HEAD; untracked files are all-added; each file cut at 1 MiB (`truncated`)",
    params: z.strictObject({ target: GitTarget, repo, path: str.min(1).optional(), scope: z.enum(["unstaged", "staged", "all"]) }),
    result: z.object({ files: z.array(TurnChangeDiffFile.extend({ truncated: z.boolean() })) }),
    errors: GIT_ERRORS,
    scope: Scope.ProjectsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "git.stage",
    transport: "rest",
    rest: post("stage"),
    summary: "Stage paths (`git add`) or every change; refused `turn_in_progress` while a turn of the session runs; answers the new status of the repo",
    params: z.strictObject({ target: GitTarget, repo, paths }),
    result: GitRepoStatus,
    errors: MUTATE_ERRORS,
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "git.unstage",
    transport: "rest",
    rest: post("unstage"),
    summary: "Unstage paths (`git restore --staged`) or everything; refused `turn_in_progress` while a turn of the session runs; answers the new status of the repo",
    params: z.strictObject({ target: GitTarget, repo, paths }),
    result: GitRepoStatus,
    errors: MUTATE_ERRORS,
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "git.discard",
    transport: "rest",
    rest: post("discard"),
    summary: "Throw away working tree changes of named paths (`git restore --worktree`); named untracked files are deleted only with `include_untracked`; never `git clean`; a path outside the repo is `invalid_input`; refused `turn_in_progress` while a turn runs",
    params: z.strictObject({ target: GitTarget, repo, paths: z.array(str.min(1)).min(1), include_untracked: z.boolean().optional() }),
    result: GitRepoStatus,
    errors: MUTATE_ERRORS,
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "git.commit",
    transport: "rest",
    rest: post("commit"),
    summary: "Commit the index (all changes first with `stage_all`; `amend` rewrites the last commit): an empty message is `invalid_input`, an empty index `nothing_to_commit`; refused `turn_in_progress` while a turn runs",
    params: z.strictObject({ target: GitTarget, repo, message: str, amend: z.boolean().optional(), stage_all: z.boolean().optional() }),
    result: z.object({ sha: str, subject: str, status: GitRepoStatus }),
    errors: [...MUTATE_ERRORS, "nothing_to_commit"],
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "git.sync",
    transport: "rest",
    rest: post("sync"),
    summary: "`fetch --prune`, `pull --ff-only` or `push` (`-u origin HEAD` with `set_upstream`), never asking for a password; a pull is refused `turn_in_progress` while a turn runs; answers the new status of the repo",
    params: z.strictObject({ target: GitTarget, repo, action: z.enum(["fetch", "pull", "push"]), set_upstream: z.boolean().optional() }),
    result: GitRepoStatus,
    errors: MUTATE_ERRORS,
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "git.branches.create",
    transport: "rest",
    rest: post("branches/create"),
    summary: "Create a local branch (from `base`, default HEAD) and switch to it unless `checkout` is false; an invalid name is `invalid_input`; a switch is refused `turn_in_progress` while a turn runs",
    params: z.strictObject({ target: GitTarget, repo, name: str.min(1), base: str.min(1).optional(), checkout: z.boolean().optional() }),
    result: GitRepoStatus,
    errors: MUTATE_ERRORS,
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "git.commit_message",
    transport: "rest",
    rest: post("commit-message"),
    summary: "A commit message written by the commit summary operation of the model from the diff of the repo (staged, or all; cut at 32 KiB); `nothing_to_commit` when there is no diff, `no_model_configured` when the host has no model",
    params: z.strictObject({ target: GitTarget, repo, scope: z.enum(["staged", "all"]).optional() }),
    result: z.object({ message: str }),
    errors: [...GIT_ERRORS, "nothing_to_commit", "no_model_configured", "operation_failed"],
    scope: Scope.ProjectsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
