import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, TaskFolderPhase } from "@agent-harness/core";
import { loadBinding } from "@agent-harness/host/ProjectBinding";
import { runGit } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSessionProject } from "@agent-harness/sessions/records/index";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService, TaskFolderPublishKind } from "@agent-harness/sessions/services/ProjectWorkspaces";
import type { TaskFolderPublication } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { getSessionProject, unbindSessionWorkspace } from "@agent-harness/sessions/services/SessionProjectBinding";
import { sendMessage, steerMessage } from "@agent-harness/sessions/services/SessionQueue";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

setDefaultTimeout(30_000);

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "tfm-"));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

function gitRepo(name: string): string {
  const dir = join(scratch(), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}

const code = async (work: Promise<unknown>): Promise<{ code?: string; detail?: unknown } | null> => await work.then(() => null, (error: { code?: string; detail?: unknown }) => error);

/** A session bound to task folder `t` of a project with one git repo `a` and the folder `t` made. */
async function world() {
  const fail = { add: false };
  const made = await freshEnv(new ScriptedGenerator(answer("ok"), answer("ok")));
  const { env, uow, clock, session } = made;
  const access = new OwnerOnly("default");
  const projects = new ProjectService({ uow, clock, base: join(scratch(), "projects"), tenant: "default", access });
  const published: { kind: string; data: TaskFolderPublication }[] = [];
  const service = new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock, runGit: (args, cwd, opts) => (fail.add && args[1] === "add" ? ((): never => { throw new Error("boom"); })() : runGit(args, cwd, opts)), publish: async (kind, data) => void published.push({ kind, data }) });
  const { project } = await projects.create(ann, { name: "Demo", repos: [gitRepo("a")] });
  await service.create(ann, project.id, { name: "t" });
  published.length = 0;
  await uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: "t" }));
  await uow.commit();
  const folder = join(project.rootPath, "workspaces", "t");
  return { ...made, env, fail, service, project, published, folder };
}

const gone = (folder: string): void => rmSync(folder, { recursive: true, force: true });
const hollow = (folder: string): void => {
  rmSync(join(folder, "a"), { recursive: true, force: true });
};

describe("a turn in a task folder", () => {
  test.each([
    ["the folder is there", () => {}, null],
    ["the folder is gone", gone, AiErrorCode.TaskFolderMissing],
    ["the folder holds none of the repos", hollow, AiErrorCode.TaskFolderMissing],
  ])("%s", async (_name, change, expected) => {
    const { env, session, project, folder, uow } = await world();
    change(folder);
    for (const start of [sendMessage, steerMessage]) {
      const failure = await code(start(env, { caller: ann, sessionId: session.id, message: "hi" }));
      expect(failure?.code ?? null).toBe(expected);
      if (expected !== null) expect(failure?.detail).toEqual({ project: project.slug, name: "t" });
    }
    if (expected !== null) expect(await uow.requests.ofSession(session.id)).toEqual([]);
  });

  test("a session with no task folder is untouched", async () => {
    const { env, session, uow } = await world();
    await uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: (await getSessionProject(env, { caller: ann, sessionId: session.id })).project!.id, workspace: null }));
    const out = await sendMessage(env, { caller: ann, sessionId: session.id, message: "hi" });
    expect(out.request.kind).toBe("message");
  });
});

describe("the ways out of a missing folder", () => {
  test("recreate, then the turn starts", async () => {
    const { env, session, service, project, folder, published } = await world();
    gone(folder);
    const made = await service.recreate(ann, project.id, "t");
    expect(made.repos.map((repo) => repo.name)).toEqual(["a"]);
    expect(published.map((one) => [one.kind, one.data.phase])).toEqual([[TaskFolderPublishKind.Created, TaskFolderPhase.Ready]]);
    const out = await sendMessage(env, { caller: ann, sessionId: session.id, message: "hi" });
    expect(out.request.kind).toBe("message");
  });

  test("unbind, then the turn starts in the project root", async () => {
    const { env, session, project, folder, uow } = await world();
    gone(folder);
    const out = await unbindSessionWorkspace(env, { caller: ann, sessionId: session.id });
    expect(out.workspace).toBeNull();
    expect(out.project?.id).toBe(project.id);
    expect((await loadBinding(uow, session))?.folder).toBe(project.rootPath);
    expect((await sendMessage(env, { caller: ann, sessionId: session.id, message: "hi" })).request.kind).toBe("message");
  });

  test("unbind of a session with no binding changes nothing", async () => {
    const { env, session, uow } = await world();
    await uow.sessionProjects.remove(session.id);
    expect(await unbindSessionWorkspace(env, { caller: ann, sessionId: session.id })).toEqual({ project: null, workspace: null });
  });
});

describe("recreate", () => {
  test("it reuses the branch the folder had, with its commit", async () => {
    const { service, project, folder } = await world();
    const dir = join(folder, "a");
    writeFileSync(join(dir, "x.txt"), "x");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "work"], dir);
    gone(folder);
    const made = await service.recreate(ann, project.id, "t");
    expect(made.repos[0]?.branch).toBe("t");
    expect(runGit(["log", "--format=%s", "-1"], join(folder, "a"))).toBe("work");
  });

  test("a folder that is there is a no-op: nothing is published", async () => {
    const { service, project, published } = await world();
    const made = await service.recreate(ann, project.id, "t");
    expect(made.repos.map((repo) => repo.created)).toEqual([false]);
    expect(published).toEqual([]);
  });

  test("the phase is Missing before and Ready after", async () => {
    const { service, project, folder } = await world();
    const phase = async (): Promise<TaskFolderPhase | undefined> => (await service.list(ann, project.id)).find((one) => one.name === "t")?.phase;
    gone(folder);
    expect(await phase()).toBe(TaskFolderPhase.Missing);
    await service.recreate(ann, project.id, "t");
    expect(await phase()).toBe(TaskFolderPhase.Ready);
  });

  test("a name no session uses and no repo has a branch for is worktree_not_found", async () => {
    const { service, project } = await world();
    expect((await code(service.recreate(ann, project.id, "other")))?.code).toBe(AiErrorCode.WorktreeNotFound);
  });

  test("a bad name is refused", async () => {
    const { service, project } = await world();
    expect((await code(service.recreate(ann, project.id, "../x")))?.code).toBe(AiErrorCode.WorkspaceNameInvalid);
  });
});

describe("recreate that fails", () => {
  test("it rolls back, publishes nothing and the folder stays Missing", async () => {
    const { service, project, folder, fail, published } = await world();
    gone(folder);
    fail.add = true;
    expect((await code(service.recreate(ann, project.id, "t")))?.code ?? "failed").toBe("failed");
    expect(published).toEqual([]);
    expect((await service.list(ann, project.id)).find((one) => one.name === "t")?.phase).toBe(TaskFolderPhase.Missing);
  });
});
