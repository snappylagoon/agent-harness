/**
 * The two worktree tools an agent manages project git worktrees (task folders) with:
 * - `worktree_read` (ops `list`, `status`, `discover`, `lineage`)
 * - `worktree_write` (ops `create`, `recreate`, `sync`, `remove`)
 *
 * Built over `ProjectWorkspaceService` so every call reuses the host's per-repo locking, rollback,
 * Windows file-lock retries, dirty/unmerged safety checks, and lineage tracking. Every call is
 * scoped to the project bound to the calling chat (or its root chat for a delegate).
 */

import { z } from "zod";

import { AiErrorCode, LineageKind, LineageOrigin, sessionIdOfConversation } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind, aiToolError } from "@agent-harness/agent";
import type { AiToolError, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { OWNER_ONLY } from "./Access";
import type { IAccessPolicy } from "./Access";
import { SessionNotFound, SessionRefused } from "./Errors";
import type { LookupUnit } from "./MemoryLookup";
import { ProjectService } from "./services/Projects";
import { ProjectWorkspaceService } from "./services/ProjectWorkspaces";
import { failure, spec, validated } from "./SearchTools";

export const WORKTREE_READ = "worktree_read";
export const WORKTREE_WRITE = "worktree_write";

export const WorktreeReadOp = {
  List: "list",
  Status: "status",
  Discover: "discover",
  Lineage: "lineage",
} as const;
export type WorktreeReadOp = (typeof WorktreeReadOp)[keyof typeof WorktreeReadOp];

export const WorktreeWriteOp = {
  Create: "create",
  Recreate: "recreate",
  Sync: "sync",
  Remove: "remove",
} as const;
export type WorktreeWriteOp = (typeof WorktreeWriteOp)[keyof typeof WorktreeWriteOp];

export const WORKTREE_LEAD =
  "Project worktrees (task folders) of this chat's project, as data.";

export type WorktreeToolsInit = {
  /** The unit of work a call works in, and how it is given back (a write is committed there). */
  readonly open: () => Promise<LookupUnit>;
  /** The tenant whose projects the tools work on; a function is read at each call. */
  readonly tenant?: string | (() => string);
  /** The access policy (`OWNER_ONLY` by default). */
  readonly policy?: IAccessPolicy;
  /** Root directory under which project folders live (`projectsBase`). */
  readonly projectsBase: string | (() => string);
  /** Optional git runner override (tests). */
  readonly runGit?: GitRunner;
  /** Scrubs secrets from text returned to the model. */
  readonly scrub?: (text: string) => string;
  /** How long a call may run, in seconds (60 by default, because git worktree ops can be slow). */
  readonly timeoutSeconds?: number;
};

const ReadSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal(WorktreeReadOp.List) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Status), name: z.string().min(1) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Discover) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Lineage) }),
]);

const WriteSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal(WorktreeWriteOp.Create),
    name: z.string().min(1),
    base: z.string().min(1).optional(),
    repos: z.array(z.string().min(1)).optional(),
    shared_directories: z.array(z.string().min(1)).optional(),
    setup: z.string().min(1).optional(),
  }),
  z.strictObject({
    op: z.literal(WorktreeWriteOp.Recreate),
    name: z.string().min(1),
  }),
  z.strictObject({
    op: z.literal(WorktreeWriteOp.Sync),
    name: z.string().min(1),
    base: z.string().min(1).optional(),
  }),
  z.strictObject({
    op: z.literal(WorktreeWriteOp.Remove),
    name: z.string().min(1),
    force: z.boolean().optional(),
  }),
]);

const WORKTREE_READ_DESCRIPTION =
  "Inspect git worktrees (task folders) of this chat's project. `op` is one of `list` (all task folders and their branches/paths/dirty/unmerged status), `status` (one task folder by `name`), `discover` (external git worktrees registered on the project's repos), or `lineage` (parent/origin lineage of task folders).";

const WORKTREE_WRITE_DESCRIPTION =
  "Create, maintain, or remove git worktrees (task folders) of this chat's project. `op` is one of `create` (`name`, optional `base` ref defaulting to the repo's live checked-out branch, optional `repos`, `shared_directories`, `setup`), `recreate` (restore a missing worktree on its recorded branch), `sync` (fast-forward a clean worktree onto `base` or the repo's live branch; refuses if dirty), or `remove` (`name`, optional `force: true` to drop dirty/unmerged work; cleans up merged branches).";

const ReadModelSchema = z.strictObject({
  op: z.enum([WorktreeReadOp.List, WorktreeReadOp.Status, WorktreeReadOp.Discover, WorktreeReadOp.Lineage]),
  name: z.string().min(1).optional().describe("Task folder name (for op=status)."),
});

const WriteModelSchema = z.strictObject({
  op: z.enum([WorktreeWriteOp.Create, WorktreeWriteOp.Recreate, WorktreeWriteOp.Sync, WorktreeWriteOp.Remove]),
  name: z.string().min(1).describe("Task folder / branch slug (e.g. 'fix-worktrees')."),
  base: z.string().min(1).optional().describe("Optional base branch, tag, or commit (for op=create or op=sync). Defaults to the repo's live checked-out branch."),
  repos: z.array(z.string().min(1)).optional().describe("Optional subset of project repo names (for op=create)."),
  shared_directories: z.array(z.string().min(1)).optional().describe("Optional relative directories to link from the main checkout, e.g. ['node_modules'] (for op=create)."),
  setup: z.string().min(1).optional().describe("Optional setup command to run in newly created worktrees (for op=create)."),
  force: z.boolean().optional().describe("Allow removing a dirty or unmerged worktree (for op=remove)."),
});

export function worktreeToolSpecs(timeoutSeconds = 60): Record<string, AiToolSpec> {
  return {
    [WORKTREE_READ]: spec(WORKTREE_READ, WORKTREE_READ_DESCRIPTION, ReadModelSchema, timeoutSeconds, AiToolAccess.Read),
    [WORKTREE_WRITE]: spec(WORKTREE_WRITE, WORKTREE_WRITE_DESCRIPTION, WriteModelSchema, timeoutSeconds, AiToolAccess.Write),
  };
}

async function projectOf(unit: LookupUnit, conversationId: string | null): Promise<{ sessionId: string; projectId: string }> {
  if (conversationId === null) {
    throw new SessionRefused(AiErrorCode.NoSession, "worktree tools work on the project of a chat, and this call runs in none");
  }
  const own = await unit.uow.sessions.get(sessionIdOfConversation(conversationId));
  if (own === null) {
    throw new SessionRefused(AiErrorCode.NoSession, "worktree tools work on the project of a chat, and this call runs in none");
  }
  const bound = await unit.uow.sessionProjects.get(own.id);
  if (bound !== null) {
    return { sessionId: own.id, projectId: bound.projectId };
  }
  if (own.parentSessionId !== null) {
    const parentBound = await unit.uow.sessionProjects.get(own.parentSessionId);
    if (parentBound !== null) {
      return { sessionId: own.id, projectId: parentBound.projectId };
    }
  }
  throw new SessionRefused(AiErrorCode.NoProject, "this chat is not attached to a project: attach a project before using worktree tools");
}

export function worktreeTools(init: WorktreeToolsInit): IAiToolRuntime[] {
  const policy = init.policy ?? OWNER_ONLY;
  const clean = init.scrub ?? ((text: string) => text);
  const timeout = init.timeoutSeconds ?? 60;
  const specs = worktreeToolSpecs(timeout);
  const tenantOf = (): string => (init.tenant === undefined ? "default" : typeof init.tenant === "function" ? init.tenant() : init.tenant);
  const baseOf = (): string => (typeof init.projectsBase === "function" ? init.projectsBase() : init.projectsBase);

  const render = (payload: unknown): string => `${WORKTREE_LEAD}\n\n${clean(JSON.stringify(payload, null, 2))}`;

  async function calling(
    tool: string,
    caller: AiCaller | null,
    conversationId: string | null,
    work: (ctx: {
      unit: LookupUnit;
      who: AiCaller;
      sessionId: string;
      projectId: string;
      workspaces: ProjectWorkspaceService;
    }) => Promise<unknown>,
  ): Promise<string | AiToolError> {
    if (caller === null) {
      return aiToolError(AiToolErrorKind.Denied, "no_caller", "this call is for a person, and it named none", false);
    }
    const unit = await init.open();
    try {
      const { sessionId, projectId } = await projectOf(unit, conversationId);
      const tenant = tenantOf();
      const projects = new ProjectService({
        uow: unit.uow,
        access: policy,
        tenant,
        base: baseOf(),
        ...(init.runGit === undefined ? {} : { runGit: init.runGit }),
      });
      const workspaces = new ProjectWorkspaceService({
        uow: unit.uow,
        access: policy,
        tenant,
        projects,
        ...(init.runGit === undefined ? {} : { runGit: init.runGit }),
      });
      const result = await work({ unit, who: caller, sessionId, projectId, workspaces });
      return render(result);
    } catch (error) {
      return failure(tool, error);
    } finally {
      await unit.release();
    }
  }

  const read = validated(specs[WORKTREE_READ] as AiToolSpec, ReadSchema, (input, caller, where) =>
    calling(WORKTREE_READ, caller, where.conversationId, async ({ who, projectId, workspaces }) => {
      switch (input.op) {
        case WorktreeReadOp.List:
          return { workspaces: await workspaces.list(who, projectId) };
        case WorktreeReadOp.Status: {
          const all = await workspaces.list(who, projectId);
          const found = all.find((w) => w.name === input.name);
          if (found === undefined) {
            throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `Task folder '${input.name}' was not found in this project.`);
          }
          return found;
        }
        case WorktreeReadOp.Discover:
          return await workspaces.discoverExternal(who, projectId);
        case WorktreeReadOp.Lineage:
          return { lineage: await workspaces.lineage(who, projectId) };
      }
    }),
  );

  const write = validated(specs[WORKTREE_WRITE] as AiToolSpec, WriteSchema, (input, caller, where) =>
    calling(WORKTREE_WRITE, caller, where.conversationId, async ({ who, sessionId, projectId, workspaces }) => {
      switch (input.op) {
        case WorktreeWriteOp.Create:
          return await workspaces.create(who, projectId, {
            name: input.name,
            ...(input.base === undefined ? {} : { base: input.base }),
            ...(input.repos === undefined ? {} : { repos: input.repos }),
            ...(input.shared_directories === undefined ? {} : { sharedDirectories: input.shared_directories }),
            ...(input.setup === undefined ? {} : { setup: input.setup }),
            parent: { kind: LineageKind.Session, id: sessionId },
            origin: LineageOrigin.Orchestrator,
          });
        case WorktreeWriteOp.Recreate:
          return await workspaces.recreate(who, projectId, input.name);
        case WorktreeWriteOp.Sync:
          return await workspaces.sync(who, projectId, {
            name: input.name,
            ...(input.base === undefined ? {} : { base: input.base }),
          });
        case WorktreeWriteOp.Remove:
          return await workspaces.remove(who, projectId, input.name, {
            ...(input.force === undefined ? {} : { force: input.force }),
          });
      }
    }),
  );

  return [read, write];
}
