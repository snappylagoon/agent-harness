import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { runGit } from "@agent-harness/plugin-projects";
import {
  WORKTREE_READ,
  WORKTREE_WRITE,
  WorktreeReadOp,
  WorktreeWriteOp,
  worktreeTools,
} from "@agent-harness/sessions";
import { OWNER_ONLY } from "@agent-harness/sessions/Access";
import { newSessionProject } from "@agent-harness/sessions/records/index";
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

async function setupWorld() {
  const root = mkdtempSync(join(tmpdir(), "agha-worktree-tools-"));
  cleanup.push(root);
  const projectsBase = join(root, "projects");
  const repoDir = join(root, "demo-repo");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(repoDir, { recursive: true });
  makeGitRepo(repoDir);

  // Advance `dev` ahead of `main` so we verify task folders default to the live checked-out branch (`dev`).
  runGit(["checkout", "-b", "dev"], repoDir);
  writeFileSync(join(repoDir, "dev.txt"), "v1\n");
  runGit(["add", "."], repoDir);
  runGit(["commit", "-m", "dev v1"], repoDir);
  const devTip = runGit(["rev-parse", "HEAD"], repoDir).trim();

  const db = fresh();
  const { session } = await seedSession(db.uow, { ownerId: "ann", tenant: "default" });
  const projects = new ProjectService({ uow: db.uow, access: OWNER_ONLY, tenant: "default", base: projectsBase });
  const { project } = await projects.create(ann, { name: "Demo", kind: "coding" });
  await projects.addRepo(ann, project.id, { path: repoDir, name: "demo-repo" });
  await db.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: null }));
  await db.uow.commit();

  const runtimes = worktreeTools({
    open: async () => ({ uow: db.uow, release: async () => await db.uow.commit() }),
    tenant: "default",
    projectsBase,
  });
  const byName = new Map([
    [WORKTREE_READ, runtimes[0]!],
    [WORKTREE_WRITE, runtimes[1]!],
  ]);

  const invoke = async (tool: string, input: Record<string, unknown>, conversationId: string | null = session.id.replaceAll("-", "")) => {
    const rt = byName.get(tool)!;
    const inv = AiToolInvocationSchema.parse({
      callId: `call-${Math.random().toString(36).slice(2)}`,
      tool,
      input,
      enabled: aiToolListEverything(),
      caller: ann,
      ...(conversationId === null ? {} : { conversationId }),
    });
    return await rt.invoke(inv);
  };

  return { db, session, project, repoDir, devTip, invoke };
}

describe("worktree_read and worktree_write tools", () => {
  test("create defaults to the live checked-out branch (dev, not stale main), syncs fast-forward, and removes cleanly", async () => {
    const { repoDir, devTip, invoke } = await setupWorld();

    // 1. Create without explicit base -> branches from live `dev`
    const created = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Create, name: "feat-alpha" });
    expect(created.kind).toBe("completed");
    if (created.kind !== "completed") return;
    const createdJson = JSON.parse(created.output.split("\n\n").slice(1).join("\n\n"));
    expect(createdJson.name).toBe("feat-alpha");
    expect(createdJson.repos[0].base).toBe("dev");
    const wtPath = createdJson.repos[0].path as string;
    expect(runGit(["rev-parse", "HEAD"], wtPath).trim()).toBe(devTip);

    // 2. Read list & status & lineage
    const listed = await invoke(WORKTREE_READ, { op: WorktreeReadOp.List });
    expect(listed.kind).toBe("completed");
    if (listed.kind === "completed") {
      expect(listed.output).toContain("feat-alpha");
    }
    const status = await invoke(WORKTREE_READ, { op: WorktreeReadOp.Status, name: "feat-alpha" });
    expect(status.kind).toBe("completed");
    const lineage = await invoke(WORKTREE_READ, { op: WorktreeReadOp.Lineage });
    expect(lineage.kind).toBe("completed");

    // 3. Advance `dev` in the main repo and sync the clean worktree
    writeFileSync(join(repoDir, "dev.txt"), "v2\n");
    runGit(["add", "."], repoDir);
    runGit(["commit", "-m", "dev v2"], repoDir);
    const devTip2 = runGit(["rev-parse", "HEAD"], repoDir).trim();

    const synced = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Sync, name: "feat-alpha" });
    expect(synced.kind).toBe("completed");
    if (synced.kind === "completed") {
      const syncJson = JSON.parse(synced.output.split("\n\n").slice(1).join("\n\n"));
      expect(syncJson.repos[0].updated).toBe(true);
      expect(syncJson.repos[0].after).toBe(devTip2);
    }
    expect(runGit(["rev-parse", "HEAD"], wtPath).trim()).toBe(devTip2);

    // 4. Dirty worktree refuses sync
    writeFileSync(join(wtPath, "dirty.txt"), "wip\n");
    const dirtySync = await invoke(WORKTREE_WRITE, { op: WorktreeWriteOp.Sync, name: "feat-alpha" });
    expect(dirtySync.kind).toBe("failed");
    if (dirtySync.kind === "failed") {
      expect(dirtySync.error.code).toBe(AiErrorCode.WorktreeDirty);
    }
    rmSync(join(wtPath, "dirty.txt"));

    // 5. Remove cleans up worktree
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
});
