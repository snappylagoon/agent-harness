
import { yamlText } from "@agent-harness/core";
import { z } from "zod";

import { AiErrorCode, LineageKind, LineageOrigin, sessionIdOfConversation } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind, aiToolError } from "@agent-harness/agent";
import type { AiToolError, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent";
import { GitError, GitErrorCode, KeyedLock } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { OWNER_ONLY } from "./Access";
import type { IAccessPolicy } from "./Access";
import { SessionError, SessionNotFound, SessionRefused } from "./Errors";
import type { LookupUnit } from "./MemoryLookup";
import { ProjectService } from "./services/Projects";
import { ProjectWorkspaceService } from "./services/ProjectWorkspaces";
import type { WorkspaceRemoved } from "./services/ProjectWorkspaces";
import { failure, spec, validated } from "./SearchTools";
import {
  WorktreeLogDisposition,
  WorktreePruneSkipReason,
  buildWorktreeSessionLog,
  planWorktreePrune,
  workspaceNameFromChildId,
} from "./WorktreeLog";
import type { WorktreeLogSessionInfo, WorktreePruneSkipped } from "./WorktreeLog";

export { WorktreeLogDisposition, WorktreePruneSkipReason };

export const WORKTREE_READ = "worktree_read";
export const WORKTREE_WRITE = "worktree_write";

export const WorktreeReadOp = {
  List: "list",
  Status: "status",
  Discover: "discover",
  Lineage: "lineage",
  Log: "log",
} as const;
export type WorktreeReadOp = (typeof WorktreeReadOp)[keyof typeof WorktreeReadOp];

export const WorktreeWriteOp = {
  Create: "create",
  Recreate: "recreate",
  Sync: "sync",
  Remove: "remove",
  Prune: "prune",
} as const;
export type WorktreeWriteOp = (typeof WorktreeWriteOp)[keyof typeof WorktreeWriteOp];

export const WORKTREE_LEAD =
  "Project worktrees (task folders) of this chat's project, as data.";

export type WorktreeToolsInit = {
  readonly open: () => Promise<LookupUnit>;
  readonly tenant?: string | (() => string);
  readonly policy?: IAccessPolicy;
  readonly projectsBase: string | (() => string);
  readonly runGit?: GitRunnerLike;
  readonly scrub?: (text: string) => string;
  readonly timeoutSeconds?: number;
};

const ReadSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal(WorktreeReadOp.List) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Status), name: z.string().min(1) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Discover) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Lineage) }),
  z.strictObject({ op: z.literal(WorktreeReadOp.Log), session_id: z.string().min(1).optional() }),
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
  z.strictObject({
    op: z.literal(WorktreeWriteOp.Prune),
    session_id: z.string().min(1).optional(),
    dry_run: z.boolean().optional(),
  }),
]);

const WORKTREE_READ_DESCRIPTION =
  "Inspect git worktrees (task folders) of this chat's project. `op` is one of `list` (all task folders and their branches/paths/dirty/unmerged status), `status` (one task folder by `name`), `discover` (external git worktrees registered on the project's repos), `lineage` (raw parent/origin lineage rows), or `log` (per-session worktree log joining lineage, session titles, and live `merged_clean`/`unmerged`/`dirty`/`in_use`/`removed` status; optional `session_id` filter).";

const WORKTREE_WRITE_DESCRIPTION =
  "Create, maintain, or remove git worktrees (task folders) of this chat's project. `op` is one of `create` (`name`, optional `base` ref defaulting to the repo's live checked-out branch, optional `repos`, `shared_directories`, `setup`), `recreate` (restore a missing worktree on its recorded branch), `sync` (fast-forward a clean worktree onto `base` or the repo's live branch; refuses if dirty), `remove` (`name`, optional `force: true` to drop dirty/unmerged work; cleans up merged branches), or `prune` (clean up all merged, clean, inactive worktrees in one call, keeping unmerged/dirty/in-use ones; optional `session_id` and `dry_run`).";

const ReadModelSchema = z.strictObject({
  op: z.enum([WorktreeReadOp.List, WorktreeReadOp.Status, WorktreeReadOp.Discover, WorktreeReadOp.Lineage, WorktreeReadOp.Log]),
  name: z.string().min(1).optional().describe("Task folder name (for op=status)."),
  session_id: z.string().min(1).optional().describe("Optional session id filter (for op=log)."),
});

const WriteModelSchema = z.strictObject({
  op: z.enum([WorktreeWriteOp.Create, WorktreeWriteOp.Recreate, WorktreeWriteOp.Sync, WorktreeWriteOp.Remove, WorktreeWriteOp.Prune]),
  name: z.string().min(1).optional().describe("Task folder / branch slug (required for create, recreate, sync, and remove; omitted for prune)."),
  base: z.string().min(1).optional().describe("Optional base branch, tag, or commit (for op=create or op=sync). Defaults to the repo's live checked-out branch."),
  repos: z.array(z.string().min(1)).optional().describe("Optional subset of project repo names (for op=create)."),
  shared_directories: z.array(z.string().min(1)).optional().describe("Optional relative directories to link from the main checkout, e.g. ['node_modules'] (for op=create)."),
  setup: z.string().min(1).optional().describe("Optional setup command to run in newly created worktrees (for op=create)."),
  force: z.boolean().optional().describe("Allow removing a dirty or unmerged worktree (for op=remove)."),
  session_id: z.string().min(1).optional().describe("Optional session id: prune only worktrees logged for that session (for op=prune)."),
  dry_run: z.boolean().optional().describe("Preview which merged clean worktrees would be removed without deleting them (for op=prune)."),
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
  throw new SessionRefused(AiErrorCode.ProjectNotFound, "this chat is not attached to a project: attach a project before using worktree tools");
}

function pruneSkipReasonOf(code: string | undefined): WorktreePruneSkipReason {
  if (code === AiErrorCode.WorktreeInUse) return WorktreePruneSkipReason.InUse;
  if (code === AiErrorCode.WorktreeUnmerged) return WorktreePruneSkipReason.Unmerged;
  if (code === AiErrorCode.WorktreeDirty || code === AiErrorCode.WorktreeAtRisk) return WorktreePruneSkipReason.Dirty;
  return WorktreePruneSkipReason.Failed;
}

const QUEUE_ABORTED = Symbol("queue_aborted");

export function worktreeTools(init: WorktreeToolsInit): IAiToolRuntime[] {
  const policy = init.policy ?? OWNER_ONLY;
  const clean = init.scrub ?? ((text: string) => text);
  const timeout = init.timeoutSeconds ?? 60;
  const specs = worktreeToolSpecs(timeout);
  const tenantOf = (): string => (init.tenant === undefined ? "default" : typeof init.tenant === "function" ? init.tenant() : init.tenant);
  const baseOf = (): string => (typeof init.projectsBase === "function" ? init.projectsBase() : init.projectsBase);

  const render = (payload: unknown): string => `${WORKTREE_LEAD}\n\n${clean(yamlText(payload))}`;

  /** One worktree_write per project at a time. Per tool set (not module-global); the lock drops an idle key. */
  const writeQueue = new KeyedLock();

  /**
   * Runs `task` after the earlier writes of the project, in submission order. A call that is aborted while it
   * waits leaves at once and never runs; its slot passes to the next call. An abort after the start is ignored here.
   */
  function queued<T>(projectId: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T | typeof QUEUE_ABORTED> {
    if (signal?.aborted === true) return Promise.resolve(QUEUE_ABORTED);
    return new Promise((resolve, reject) => {
      let started = false;
      let left = false;
      const onAbort = (): void => {
        if (started) return;
        left = true;
        resolve(QUEUE_ABORTED);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      writeQueue
        .run(projectId, async () => {
          if (left) return QUEUE_ABORTED;
          started = true;
          return await task();
        })
        .then(resolve, reject)
        .finally(() => signal?.removeEventListener("abort", onAbort));
    });
  }

  /**
   * Phase 1 opens a unit only to resolve the session, the project and the caller, then releases it: no unit is
   * held while a call waits in the queue. Phase 2 opens a fresh unit for the work. The services keep short reads
   * and writes on that unit and run every git call through `uow.outside`, so the lease is never held across git.
   */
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
    queue?: { readonly signal: AbortSignal | undefined },
  ): Promise<string | AiToolError> {
    if (caller === null) {
      return aiToolError(AiToolErrorKind.Denied, "no_caller", "this call is for a person, and it named none", false);
    }
    try {
      const first = await init.open();
      let target: { sessionId: string; projectId: string };
      try {
        target = await projectOf(first, conversationId);
      } finally {
        await first.release();
      }
      const { sessionId, projectId } = target;
      const run = async (): Promise<string> => {
        const unit = await init.open();
        try {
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
          return render(await work({ unit, who: caller, sessionId, projectId, workspaces }));
        } finally {
          await unit.release();
        }
      };
      if (queue === undefined) return await run();
      const done = await queued(projectId, queue.signal, run);
      return done === QUEUE_ABORTED
        ? aiToolError(AiToolErrorKind.Timeout, "queue_aborted", "the call was cancelled while it waited for an earlier worktree_write of this project", true)
        : done;
    } catch (error) {
      if (error instanceof GitError) {
        const retryable = error.timedOut || error.code === GitErrorCode.QueueFull;
        return aiToolError(error.timedOut ? AiToolErrorKind.Timeout : AiToolErrorKind.Target, error.code, clean(error.message), retryable);
      }
      return failure(tool, error);
    }
  }

  const read = validated(specs[WORKTREE_READ] as AiToolSpec, ReadSchema, (input, caller, where) =>
    calling(WORKTREE_READ, caller, where.conversationId, async ({ unit, who, projectId, workspaces }) => {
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
        case WorktreeReadOp.Log: {
          const lineage = await workspaces.lineage(who, projectId);
          const sessionIds = [...new Set(lineage.flatMap((row) => (row.parentKind === LineageKind.Session ? [row.parentId] : [])))];
          const sessions = sessionIds.length === 0 ? [] : await unit.uow.sessions.byIds(sessionIds);
          const sessionsById = new Map<string, WorktreeLogSessionInfo>(
            sessions.map((s) => [s.id, { id: s.id, title: s.title, state: s.state }]),
          );
          const live = await workspaces.list(who, projectId);
          return buildWorktreeSessionLog({
            projectId,
            lineage,
            workspaces: live,
            sessionsById,
            sessionFilter: input.session_id,
          });
        }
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
        case WorktreeWriteOp.Prune: {
          const dryRun = input.dry_run === true;
          let allowedNames: ReadonlySet<string> | null = null;
          if (input.session_id !== undefined) {
            const lineage = await workspaces.lineage(who, projectId);
            allowedNames = new Set(
              lineage
                .filter((row) => row.childKind === LineageKind.TaskFolder && row.parentKind === LineageKind.Session && row.parentId === input.session_id)
                .map((row) => workspaceNameFromChildId(projectId, row.childId)),
            );
          }
          const live = await workspaces.list(who, projectId);
          const plan = planWorktreePrune(live, allowedNames);
          if (dryRun) {
            return {
              dryRun: true,
              sessionFilter: input.session_id ?? null,
              removed: [] as string[],
              wouldRemove: plan.eligible.map((c) => c.name),
              skipped: plan.skipped,
            };
          }
          const removed: { readonly name: string; readonly repos: WorkspaceRemoved["repos"] }[] = [];
          const skipped: WorktreePruneSkipped[] = [...plan.skipped];
          for (const candidate of plan.eligible) {
            try {
              const outcome = await workspaces.remove(who, projectId, candidate.name);
              removed.push({ name: candidate.name, repos: outcome.repos });
            } catch (error) {
              const code = error instanceof SessionError ? error.code : undefined;
              skipped.push({
                name: candidate.name,
                reason: pruneSkipReasonOf(code),
                branch: candidate.branch,
                detail: clean(error instanceof Error ? error.message : String(error)),
              });
            }
          }
          return {
            dryRun: false,
            sessionFilter: input.session_id ?? null,
            removed: removed.map((r) => r.name),
            removedDetails: removed,
            skipped,
          };
        }
      }
    }, { signal: where.signal }),
  );

  return [read, write];
}
