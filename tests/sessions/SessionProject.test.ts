import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { newProject } from "@agent-harness/sessions/records/index";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { getSessionProject } from "@agent-harness/sessions/services/SessionProjectBinding";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession } from "../db/support";

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const bob: AiCaller = { id: "bob", name: null, kind: "user" };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** `folders` are the task folders made under the project's `workspaces` folder. */
async function world(folders: readonly string[] = ["fix-1.2", "one", "two"]) {
  const root = mkdtempSync(join(tmpdir(), "sp-"));
  roots.push(root);
  for (const name of folders) {
    mkdirSync(join(root, "workspaces", name), { recursive: true });
  }
  const { uow, clock } = fresh();
  await seedSession(uow);
  const env = createSessionEnv({ uow, clock, agents: null, heartbeatSeconds: 0 });
  const project = newProject({ tenant: "default", name: "Shop", slug: "shop", rootPath: root, ownerId: "ann" });
  await uow.projects.create(project);
  return { uow, env, project };
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("a session created in a project", () => {
  test.each(["id", "slug"] as const)("binds by project %s and reads back with its workspace", async (by) => {
    const { env, project } = await world();
    const made = await createSession(env, { caller: ann, agentRef: "a", project: by === "id" ? project.id : project.slug, workspace: "fix-1.2" });
    const got = await getSessionProject(env, { caller: ann, sessionId: made.session.id });
    expect(got.project?.id).toBe(project.id);
    expect(got.workspace).toBe("fix-1.2");
  });

  test("with no project the read is empty", async () => {
    const { env } = await world();
    const made = await createSession(env, { caller: ann, agentRef: "a" });
    expect(await getSessionProject(env, { caller: ann, sessionId: made.session.id })).toEqual({ project: null, workspace: null });
  });

  test("the same idempotency key returns the session and does not rebind", async () => {
    const { env, project, uow } = await world();
    const first = await createSession(env, { caller: ann, agentRef: "a", idempotencyKey: "k", project: project.slug, workspace: "one" });
    const again = await createSession(env, { caller: ann, agentRef: "a", idempotencyKey: "k", project: project.slug, workspace: "two" });
    expect(again.created).toBe(false);
    expect((await uow.sessionProjects.get(first.session.id))?.workspace).toBe("one");
  });

  test.each([
    { why: "an unknown project", caller: ann, project: "nope", workspace: undefined, error: AiErrorCode.ProjectNotFound },
    { why: "a project the caller may not view", caller: bob, project: "shop", workspace: undefined, error: AiErrorCode.ProjectNotFound },
    { why: "a workspace folder that is not made", caller: ann, project: "shop", workspace: "absent", error: AiErrorCode.WorktreeNotFound },
    { why: "an unknown project with a workspace", caller: ann, project: "nope", workspace: "one", error: AiErrorCode.ProjectNotFound },
    { why: "a workspace without a project", caller: ann, project: undefined, workspace: "w", error: "invalid_input" },
    ...["a/b", "..", ".", "a\\b", "", ".hidden", "x y"].map((name) => ({ why: `the workspace '${name}'`, caller: ann, project: "shop", workspace: name, error: "invalid_input" })),
  ])("$why is refused and no session is left behind", async ({ caller, project, workspace, error }) => {
    const { env, uow } = await world();
    const input = { caller, agentRef: "a", idempotencyKey: "k", ...(project === undefined ? {} : { project }), ...(workspace === undefined ? {} : { workspace }) };
    expect(await code(createSession(env, input))).toBe(error);
    expect(await uow.sessions.byKey("manual", null, "k", { tenant: "default" })).toBeNull();
  });
});
