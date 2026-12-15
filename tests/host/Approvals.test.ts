import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, ProjectRole } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { newProject, newProjectPerson, newSessionApprovalAsk, newSessionProject } from "@agent-harness/sessions";

// approvals.inbox, claim and release through the host with the project team policy: the service's own rules are in tests/sessions/ApprovalClaims.test.ts.

const ann = AiCallerSchema.parse({ id: "ann" });
const ed = AiCallerSchema.parse({ id: "ed" });
const out = AiCallerSchema.parse({ id: "out" });
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

/** A project with ann (owner of the session) and ed (editor), one session bound to it and one pending ask. */
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "host-apr-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projectRoles: true,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  const { session } = await host.createSession({ caller: ann });
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  const ask = newSessionApprovalAsk({ askId: "k", rootSessionId: session.id, raisedSessionId: session.id, raisedTurnId: "t", path: [session.id], tool: "bash", createdAt: new Date() });
  await host.withEnv(async (env) => {
    await env.uow.projects.create(project);
    await env.uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: ed.id, role: ProjectRole.Editor }));
    await env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id }));
    await env.uow.approvalAsks.add(ask);
  });
  return { host, ask };
}

test("the inbox lists only the asks the caller may run", async () => {
  const { host, ask } = await world();
  expect((await host.listApprovalInbox({ caller: ann })).items.map((item) => item.id)).toEqual([ask.id]);
  expect((await host.listApprovalInbox({ caller: ed })).items.map((item) => item.id)).toEqual([ask.id]);
  expect((await host.listApprovalInbox({ caller: out })).items).toEqual([]);
});

test("a second person is refused while a claim holds, and may claim after the release", async () => {
  const { host, ask } = await world();
  await host.claimApproval({ caller: ann, approvalId: ask.id });
  await expect(host.claimApproval({ caller: ed, approvalId: ask.id })).rejects.toMatchObject({ code: AiErrorCode.ApprovalClaimed });
  expect((await host.listApprovalInbox({ caller: ed })).items[0]?.claimedBy).toBe(ann.id);
  await host.releaseApproval({ caller: ann, approvalId: ask.id });
  expect((await host.claimApproval({ caller: ed, approvalId: ask.id })).claimedBy).toBe(ed.id);
});
