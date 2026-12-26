import { toolData } from "../support/ToolData";
import { afterEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolErrorKind } from "@agent-harness/agent/tools/Contract";
import { GitError, GitErrorCode, runGit } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import {
  WORKTREE_READ,
  WORKTREE_WRITE,
  WorktreeLogDisposition,
  WorktreePruneSkipReason,
  WorktreeReadOp,
  WorktreeWriteOp,
  classifyWorktreeDisposition,
  worktreeTools,
} from "@agent-harness/sessions";
import { LineageKind, LineageOrigin } from "@agent-harness/core";
import { OWNER_ONLY } from "@agent-harness/sessions/Access";
import { newLineage, newSessionProject } from "@agent-harness/sessions/records/index";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const cleanup: string[] = [];

afterEach(() => {
  while (cleanup.length > 0) {
    rmSync(cleanup.pop()!, { recursive: true, force: true });
  }
});

function makeGitRepo(dir: string): void {
  runGit(["init", "-b", "main"], dir);
  runGit(["config", "user.email", "test@example.com"], dir);
  runGit(["config", "user.name", "Test"], dir);
  writeFileSync(join(dir, "README.md"), "hello\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-m", "initial"], dir);
}

type World = Awaited<ReturnType<typeof setupWorld>>;

async function setupWorld() {
  const root = mkdtempSync(join(tmpdir(), "agha-worktree-tools-"));
  cleanup.push(root);
  const projectsBase = join(root, "projects");
  const repoDir = join(root, "demo-repo");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(repoDir, { recursive: true });
  makeGitRepo(repoDir);

  runGit(["checkout", "-b", "dev"], repoDir);
  writeFileSync(join(repoDir, "dev.txt"), "v1\n");
  runGit(["add", "."], repoDir);
  runGit(["commit", "-m", "dev v1"], repoDir);
  const devTip = runGit(["rev-parse", "HEAD"], repoDir).trim();

  const db = fresh();
  const { session } = await seedSession(db.uow, { ownerId: "ann", tenant: "default" });
  const projects = new ProjectService({ uow: db.uow, access: OWNER_ONLY, tenant: "default", base: projectsBase });
  const { project } = await projects.create(ann, { name: "Demo" });
  await projects.addRepo(ann, project.id, { path: repoDir, name: "demo-repo" });
  await db.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: null }));
  await db.uow.commit();

  // A git runner that parks every call while `gate.hold` is set; the test lets parked calls go one at a time.
  const gate = { hold: false, waiting: [] as Array<() => void>, maxWaiting: 0, open: 0, maxOpen: 0 };
  // Only the git of a write is parked: a worktree_read runs in the `reading` context and its git goes through.
  const reading = new AsyncLocalStorage<true>();
  const gated: GitRunnerLike = async (args, cwd) => {
    if (gate.hold && reading.getStore() !== true) {
      await new Promise<void>((resolve) => {
        gate.waiting.push(resolve);
        gate.maxWaiting = Math.max(gate.maxWaiting, gate.waiting.length);
      });
    }
    return runGit(args, cwd);
  };
  const runtimes = worktreeTools({
    open: async () => {
      gate.open += 1;
      gate.maxOpen = Math.max(gate.maxOpen, gate.open);
      return { uow: db.uow, release: async () => { gate.open -= 1; await db.uow.commit(); } };
    },
    tenant: "default",
    projectsBase,
    runGit: gated,
  });
  const byName = new Map([
    [WORKTREE_READ, runtimes[0]!],
    [WORKTREE_WRITE, runtimes[1]!],
  ]);

  const invoke = async (tool: string, input: Record<string, unknown>, conversationId: string | null = session.id.replaceAll("-", ""), signal?: AbortSignal) => {
    const rt = byName.get(tool)!;
    const inv = AiToolInvocationSchema.parse({
      callId: `call-${Math.random().toString(36).slice(2)}`,
      tool,
      input,
      enabled: aiToolListEverything(),
      caller: ann,
      ...(signal === undefined ? {} : { signal }),
      ...(conversationId === null ? {} : { conversationId }),
    });
    return tool === WORKTREE_READ ? await reading.run(true, async () => await rt.invoke(inv)) : await rt.invoke(inv);
  };

  return { db, session, project, repoDir, devTip, invoke, gate };
}

describe("worktree_read and worktree_write tools", () => {
  test("create defaults to the live checked-out branch (dev, not stale main), syncs fast-forward, and removes cleanly", async () => {
    const { repoDir, devTip, invoke } = await setupWorld();

    const created = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "feat-alpha" });
    expect(created.kind).toBe("completed");
    if (created.kind !== "completed") return;
    const createdJson = toolData<{ name: string; repos: readonly { base: string; path: string }[] }>(created.output);
    expect(createdJson.name).toBe("feat-alpha");
    expect(createdJson.repos[0]!.base).toBe("dev");
    const wtPath = createdJson.repos[0]!.path;
    expect(runGit(["rev-parse", "HEAD"], wtPath).trim()).toBe(devTip);

    const listed = await invoke(WORKTREE_READ, { op: WorktreeReadOp.List });
    expect(listed.kind).toBe("completed");
    if (listed.kind === "completed") {
      expect(listed.output).toContain("feat-alpha");
    }
    const status = await invoke(WORKTREE_READ, { op: WorktreeReadOp.Status, name: "feat-alpha" });
    expect(status.kind).toBe("completed");
    const lineage = await invoke(WORKTREE_READ, { op: WorktreeReadOp.Lineage });
    expect(lineage.kind).toBe("completed");

    writeFileSync(join(repoDir, "dev.txt"), "v2\n");
    runGit(["add", "."], repoDir);
    runGit(["commit", "-m", "dev v2"], repoDir);
    const devTip2 = runGit(["rev-parse", "HEAD"], repoDir).trim();

    const synced = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Sync, name: "feat-alpha" });
    expect(synced.kind).toBe("completed");
    if (synced.kind === "completed") {
      const syncJson = toolData<{ repos: readonly { updated: boolean; after: string }[] }>(synced.output);
      expect(syncJson.repos[0]!.updated).toBe(true);
      expect(syncJson.repos[0]!.after).toBe(devTip2);
    }
    expect(runGit(["rev-parse", "HEAD"], wtPath).trim()).toBe(devTip2);

    writeFileSync(join(wtPath, "dirty.txt"), "wip\n");
    const dirtySync = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Sync, name: "feat-alpha" });
    expect(dirtySync.kind).toBe("failed");
    if (dirtySync.kind === "failed") {
      expect(dirtySync.error.code).toBe(AiErrorCode.WorktreeDirty);
    }
    rmSync(join(wtPath, "dirty.txt"));

    const removed = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Remove, name: "feat-alpha" });
    expect(removed.kind).toBe("completed");
  }, 20_000);

  test("refuses calls with no session or unknown task folder", async () => {
    const { invoke } = await setupWorld();
    const noSession = await invoke(WORKTREE_READ, { op: WorktreeReadOp.List }, null);
    expect(noSession.kind).toBe("failed");
    if (noSession.kind === "failed") {
      expect(noSession.error.code).toBe(AiErrorCode.NoSession);
    }
    const missing = await invoke(WORKTREE_READ, { op: WorktreeReadOp.Status, name: "no-such-folder" });
    expect(missing.kind).toBe("failed");
    if (missing.kind === "failed") {
      expect(missing.error.code).toBe(AiErrorCode.WorktreeNotFound);
    }
  });

  test("surfaces scrubbed GitError code, message, and retryable flag instead of generic worktree_write_failed", async () => {
    const { db, session, projectsBase } = await (async () => {
      const w = await setupWorld();
      return { ...w, projectsBase: join(w.project.rootPath, "..") };
    })();
    const cases: ReadonlyArray<readonly [GitError, AiToolErrorKind, string, boolean]> = [
      [new GitError("git worktree failed: error: locked (marker-to-scrub)", ["worktree", "remove"], false, GitErrorCode.Failed), "target", GitErrorCode.Failed, false],
      [new GitError("git ls-files failed: timed out", ["ls-files"], true, GitErrorCode.Failed), "timeout", GitErrorCode.Failed, true],
      [new GitError("git worktree failed: queue is full", ["worktree", "add"], false, GitErrorCode.QueueFull), "target", GitErrorCode.QueueFull, true],
    ];
    for (const [err, expectedKind, expectedCode, expectedRetryable] of cases) {
      const [, writeRt] = worktreeTools({
        open: async () => ({ uow: db.uow, release: async () => await db.uow.commit() }),
        tenant: "default",
        projectsBase,
        runGit: () => { throw err; },
        scrub: (text) => text.replaceAll("marker-to-scrub", "[scrubbed]"),
      });
      const out = await writeRt!.invoke(AiToolInvocationSchema.parse({
        callId: "call-git-err",
        tool: WORKTREE_WRITE,
        input: { op: WorktreeWriteOp.Create, name: "err-case" },
        enabled: aiToolListEverything(),
        caller: ann,
        conversationId: session.id.replaceAll("-", ""),
      }));
      expect(out.kind).toBe("failed");
      if (out.kind === "failed") {
        expect(out.error.kind).toBe(expectedKind);
        expect(out.error.code).toBe(expectedCode);
        expect(out.error.retryable).toBe(expectedRetryable);
        expect(out.error.message).not.toBe("worktree_write failed");
        expect(out.error.message).not.toContain("marker-to-scrub");
      }
    }
  });
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Lets parked git calls go one at a time until every call settled; returns the most calls parked at once. */
async function drain(world: World, calls: Array<Promise<unknown>>): Promise<void> {
  let settled = false;
  void Promise.allSettled(calls).then(() => { settled = true; });
  while (!settled) {
    world.gate.waiting.shift()?.();
    await sleep(5);
  }
  world.gate.hold = false;
}

const create = (world: World, name: string, conversationId?: string | null, signal?: AbortSignal) =>
  world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name }, conversationId === undefined ? world.session.id.replaceAll("-", "") : conversationId, signal);

describe("worktree_write queue", () => {
  test.each([2, 3])("%i writes of one project run one after another, in submission order", async (count) => {
    const world = await setupWorld();
    world.gate.hold = true;
    const names = Array.from({ length: count }, (_, i) => `q${i}`);
    const order: string[] = [];
    const calls = names.map((name) => create(world, name).then((out) => { order.push(name); return out; }));
    await sleep(100);
    expect(world.gate.waiting.length).toBe(1);
    await drain(world, calls);
    const outs = await Promise.all(calls);
    expect(outs.map((o) => o.kind)).toEqual(names.map(() => "completed"));
    expect(order).toEqual(names);
    expect(world.gate.maxWaiting).toBe(1);
  }, 30_000);

  test("queued writes hold no unit: only the running one is open", async () => {
    const world = await setupWorld();
    world.gate.hold = true;
    const calls = [create(world, "u0"), create(world, "u1"), create(world, "u2")];
    await sleep(100);
    expect(world.gate.open).toBe(1);
    await drain(world, calls);
    await Promise.all(calls);
    expect(world.gate.open).toBe(0);
  }, 30_000);

  test("writes of two projects overlap", async () => {
    const world = await setupWorld();
    const { session: other } = await seedSession(world.db.uow, { ownerId: "ann", tenant: "default" });
    const projects = new ProjectService({ uow: world.db.uow, access: OWNER_ONLY, tenant: "default", base: join(tmpdir(), "agha-wt-other") });
    const { project } = await projects.create(ann, { name: "Other" });
    await projects.addRepo(ann, project.id, { path: world.repoDir, name: "other-repo" });
    await world.db.uow.sessionProjects.bind(newSessionProject({ sessionId: other.id, projectId: project.id, workspace: null }));
    await world.db.uow.commit();
    cleanup.push(join(tmpdir(), "agha-wt-other"));
    world.gate.hold = true;
    const calls = [create(world, "p0"), create(world, "p1", other.id.replaceAll("-", ""))];
    await sleep(100);
    expect(world.gate.waiting.length).toBe(2);
    await drain(world, calls);
    await Promise.all(calls);
  }, 30_000);

  test("a queued write aborted by its signal is dropped and the others still run", async () => {
    const world = await setupWorld();
    world.gate.hold = true;
    const abort = new AbortController();
    const first = create(world, "a0");
    const dropped = create(world, "a1", undefined, abort.signal);
    const last = create(world, "a2");
    await sleep(100);
    abort.abort();
    const gone = await dropped;
    expect(gone.kind).toBe("failed");
    if (gone.kind === "failed") expect(gone.error.code).toBe("queue_aborted");
    await drain(world, [first, last]);
    expect((await first).kind).toBe("completed");
    expect((await last).kind).toBe("completed");
    const listed = await world.invoke(WORKTREE_READ, { op: WorktreeReadOp.List });
    if (listed.kind === "completed") expect(listed.output).not.toContain("a1");
  }, 30_000);

  test("a read completes within 100 ms while a write is blocked in git", async () => {
    // The read runs real git (slow to start on some hosts), so the budget is on top of an unblocked read.
    const world = await setupWorld();
    const timed = async (): Promise<{ ms: number; kind: string }> => {
      const started = performance.now();
      const out = await world.invoke(WORKTREE_READ, { op: WorktreeReadOp.List });
      return { ms: performance.now() - started, kind: out.kind };
    };
    const free = await timed();
    world.gate.hold = true;
    const blocked = create(world, "r0");
    await sleep(100);
    const listed = await timed();
    expect(listed.ms).toBeLessThan(free.ms + 100);
    expect(listed.kind).toBe("completed");
    await drain(world, [blocked]);
    await blocked;
  }, 30_000);
});

describe("worktree_read op=log and worktree_write op=prune", () => {
  test.each([
    [{ presentOnDisk: false, dirty: false, unmerged: false, activeSessionCount: 0 }, WorktreeLogDisposition.Removed],
    [{ presentOnDisk: true, dirty: false, unmerged: true, activeSessionCount: 0 }, WorktreeLogDisposition.Unmerged],
    [{ presentOnDisk: true, dirty: true, unmerged: true, activeSessionCount: 1 }, WorktreeLogDisposition.Unmerged],
    [{ presentOnDisk: true, dirty: true, unmerged: false, activeSessionCount: 0 }, WorktreeLogDisposition.Dirty],
    [{ presentOnDisk: true, dirty: false, unmerged: false, activeSessionCount: 2 }, WorktreeLogDisposition.InUse],
    [{ presentOnDisk: true, dirty: false, unmerged: false, activeSessionCount: 0 }, WorktreeLogDisposition.MergedClean],
  ] as const)("classifyWorktreeDisposition(%p) -> %s", (input, expected) => {
    expect(classifyWorktreeDisposition(input)).toBe(expected);
  });

  test("groups worktrees by session with titles, deduplicates lineage rows, classifies live states, and prunes only merged_clean worktrees", async () => {
    const world = await setupWorld();
    await world.db.uow.sessions.setTitle(world.session.id, "Lead Orchestrator", null);
    const { session: otherSession } = await seedSession(world.db.uow, { ownerId: "ann", tenant: "default" });
    await world.db.uow.sessions.setTitle(otherSession.id, "Feature Builder", null);
    await world.db.uow.sessionProjects.bind(newSessionProject({ sessionId: otherSession.id, projectId: world.project.id, workspace: null }));
    await world.db.uow.commit();

    const otherConv = otherSession.id.replaceAll("-", "");

    // 1. merged-wt created by world.session (stays at devTip -> merged & clean)
    const mergedOut = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "merged-wt" });
    expect(mergedOut.kind).toBe("completed");
    // Simulate a follow-up bind lineage row with empty checkouts for the same (session, workspace)
    await world.db.uow.lineage.put(
      newLineage({
        tenant: "default",
        projectId: world.project.id,
        parentKind: LineageKind.Session,
        parentId: world.session.id,
        childKind: LineageKind.TaskFolder,
        childId: `${world.project.id}/merged-wt`,
        origin: LineageOrigin.Orchestrator,
        createdBy: "ann",
        checkouts: [],
      }),
    );
    await world.db.uow.commit();

    // 2. unmerged-wt created by world.session (has an unmerged commit)
    const unmergedOut = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "unmerged-wt" });
    expect(unmergedOut.kind).toBe("completed");
    const unmergedCreated = toolData((unmergedOut as { kind: "completed"; output: string }).output) as { repos: { path: string }[] };
    const unmergedPath = unmergedCreated.repos[0]!.path;
    writeFileSync(join(unmergedPath, "feature.ts"), "export const x = 1;\n");
    runGit(["add", "."], unmergedPath);
    runGit(["commit", "-m", "unmerged feature commit"], unmergedPath);

    // 3. dirty-wt created by otherSession (has uncommitted file)
    const dirtyOut = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "dirty-wt" }, otherConv);
    expect(dirtyOut.kind).toBe("completed");
    const dirtyCreated = toolData((dirtyOut as { kind: "completed"; output: string }).output) as { repos: { path: string }[] };
    const dirtyPath = dirtyCreated.repos[0]!.path;
    writeFileSync(join(dirtyPath, "wip.txt"), "uncommitted\n");

    // 4. active-wt created by otherSession (bound to an active child session)
    const activeOut = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "active-wt" }, otherConv);
    expect(activeOut.kind).toBe("completed");
    const { session: boundWorker } = await seedSession(world.db.uow, { ownerId: "ann", tenant: "default" });
    await world.db.uow.sessionProjects.bind(newSessionProject({ sessionId: boundWorker.id, projectId: world.project.id, workspace: "active-wt" }));
    await world.db.uow.commit();

    // 5. other-clean-wt created by otherSession (merged & clean)
    const otherCleanOut = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "other-clean-wt" }, otherConv);
    expect(otherCleanOut.kind).toBe("completed");

    type LogData = {
      summary: { totalLogged: number; presentOnDisk: number; mergedClean: number; unmerged: number; dirty: number; inUse: number; removed: number };
      sessions: {
        sessionId: string;
        sessionTitle: string | null;
        entries: { workspace: string; disposition: string; safeToClean: boolean; checkouts: { branch: string | null }[] }[];
      }[];
    };

    // Inspect full session log
    const logRes = await world.invoke(WORKTREE_READ, { op: WorktreeReadOp.Log });
    expect(logRes.kind).toBe("completed");
    if (logRes.kind !== "completed") return;
    const log = toolData(logRes.output) as LogData;
    expect(log.summary).toEqual({
      totalLogged: 5,
      presentOnDisk: 5,
      mergedClean: 2,
      unmerged: 1,
      dirty: 1,
      inUse: 1,
      removed: 0,
    });
    expect(log.sessions.length).toBe(2);

    const leadGroup = log.sessions.find((g) => g.sessionId === world.session.id)!;
    expect(leadGroup.sessionTitle).toBe("Lead Orchestrator");
    // Deduplicated merged-wt + unmerged-wt = 2 entries, and merged-wt preserved its checkout record
    expect(leadGroup.entries.length).toBe(2);
    const mergedEntry = leadGroup.entries.find((e) => e.workspace === "merged-wt")!;
    expect(mergedEntry.disposition).toBe(WorktreeLogDisposition.MergedClean);
    expect(mergedEntry.safeToClean).toBe(true);
    expect(mergedEntry.checkouts.length).toBe(1);
    expect(mergedEntry.checkouts[0]!.branch).toBe("merged-wt");

    const unmergedEntry = leadGroup.entries.find((e) => e.workspace === "unmerged-wt")!;
    expect(unmergedEntry.disposition).toBe(WorktreeLogDisposition.Unmerged);
    expect(unmergedEntry.safeToClean).toBe(false);

    // Filter log by session_id
    const filteredLogRes = await world.invoke(WORKTREE_READ, { op: WorktreeReadOp.Log, session_id: otherSession.id });
    expect(filteredLogRes.kind).toBe("completed");
    if (filteredLogRes.kind === "completed") {
      const filtered = toolData(filteredLogRes.output) as LogData;
      expect(filtered.sessions.length).toBe(1);
      expect(filtered.sessions[0]!.sessionId).toBe(otherSession.id);
      expect(filtered.sessions[0]!.sessionTitle).toBe("Feature Builder");
      expect(filtered.summary.totalLogged).toBe(3);
    }

    type PruneData = { dryRun: boolean; wouldRemove?: string[]; removed: string[]; skipped: { name: string; reason: string; branch: string | null }[] };

    // Dry-run prune scoped to world.session
    const dryPrune = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Prune, session_id: world.session.id, dry_run: true });
    expect(dryPrune.kind).toBe("completed");
    if (dryPrune.kind === "completed") {
      const dryData = toolData(dryPrune.output) as PruneData;
      expect(dryData.dryRun).toBe(true);
      expect(dryData.wouldRemove).toEqual(["merged-wt"]);
      expect(dryData.removed).toEqual([]);
      expect(dryData.skipped).toEqual([{ name: "unmerged-wt", reason: WorktreePruneSkipReason.Unmerged, branch: "unmerged-wt" }]);
    }

    // Scoped prune for world.session removes only merged-wt, leaves other-clean-wt untouched
    const scopedPrune = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Prune, session_id: world.session.id });
    expect(scopedPrune.kind).toBe("completed");
    if (scopedPrune.kind === "completed") {
      const scopedData = toolData(scopedPrune.output) as PruneData;
      expect(scopedData.removed).toEqual(["merged-wt"]);
      expect(scopedData.skipped).toEqual([{ name: "unmerged-wt", reason: WorktreePruneSkipReason.Unmerged, branch: "unmerged-wt" }]);
    }

    // Project-wide prune removes remaining merged_clean (other-clean-wt) and reports all 3 kept worktrees
    const fullPrune = await world.invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Prune });
    expect(fullPrune.kind).toBe("completed");
    if (fullPrune.kind === "completed") {
      const fullData = toolData(fullPrune.output) as PruneData;
      expect(fullData.removed).toEqual(["other-clean-wt"]);
      const reasons = Object.fromEntries(fullData.skipped.map((s) => [s.name, s.reason]));
      expect(reasons).toEqual({
        "active-wt": WorktreePruneSkipReason.InUse,
        "dirty-wt": WorktreePruneSkipReason.Dirty,
        "unmerged-wt": WorktreePruneSkipReason.Unmerged,
      });
    }

    // Log after prune keeps removed worktrees in historical log with disposition "removed"
    const afterLogRes = await world.invoke(WORKTREE_READ, { op: WorktreeReadOp.Log });
    expect(afterLogRes.kind).toBe("completed");
    if (afterLogRes.kind === "completed") {
      const afterLog = toolData(afterLogRes.output) as LogData;
      expect(afterLog.summary).toEqual({
        totalLogged: 5,
        presentOnDisk: 3,
        mergedClean: 0,
        unmerged: 1,
        dirty: 1,
        inUse: 1,
        removed: 2,
      });
    }
  }, 45_000);
});
