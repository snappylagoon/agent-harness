import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ProjectRole } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";

// Project roles at the doors that are not a session service (`canViewSession`): the event log and the host's own reads. The decision
// table itself is tests/sessions/ProjectAccess.test.ts; this proves the host mounts it only when asked and that events follow the roles.

const ann = AiCallerSchema.parse({ id: "ann" }); // owns the session and the project
const vera = AiCallerSchema.parse({ id: "vera" }); // project viewer
const eddie = AiCallerSchema.parse({ id: "eddie" }); // project editor
const out = AiCallerSchema.parse({ id: "out" }); // not in the project
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: Partial<HostOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "host-roles-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    ...options,
  });
  hosts.push(host);
  const projectId = (await host.createProject({ caller: ann, name: "Team" })).project.id;
  await host.addProjectPerson({ caller: ann, projectId, person: vera.id, role: ProjectRole.Viewer });
  await host.addProjectPerson({ caller: ann, projectId, person: eddie.id, role: ProjectRole.Editor });
  const { session } = await host.createSession({ caller: ann, project: projectId });
  return { host, projectId, sessionId: session.id };
}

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

const heard = async (host: IHost, caller: typeof ann, type: string, sessionId: string): Promise<boolean> =>
  (await host.readEvents({ caller, types: [type] })).events.some((event) => event.data["session_id"] === sessionId);

describe("events of a session bound to a project", () => {
  const table: readonly (readonly [string, typeof ann, boolean])[] = [
    ["the owner", ann, true],
    ["a project viewer", vera, true],
    ["a project editor", eddie, true],
    ["a non-member", out, false],
  ];

  test.each(table)("%s: session.updated of the bound session reaches them: %p", async (_name, caller, expected) => {
    const { host, sessionId } = await open({ projectRoles: true });
    await host.updateSession({ caller: ann, sessionId, title: "renamed" });
    expect(await heard(host, caller, EventType.SessionUpdated, sessionId)).toBe(expected);
  });

  test.each(table)("%s: session.deleted of the bound session reaches them: %p", async (_name, caller, expected) => {
    const { host, sessionId } = await open({ projectRoles: true });
    await host.deleteSession({ caller: ann, sessionId });
    expect(await heard(host, caller, EventType.SessionDeleted, sessionId)).toBe(expected);
  });

  test("removing a person stops delivery at the next event", async () => {
    const { host, projectId, sessionId } = await open({ projectRoles: true });
    await host.updateSession({ caller: ann, sessionId, title: "one" });
    expect(await heard(host, vera, EventType.SessionUpdated, sessionId)).toBe(true);
    await host.removeProjectPerson({ caller: ann, projectId, person: vera.id });
    await host.updateSession({ caller: ann, sessionId, title: "two" });
    expect(await heard(host, vera, EventType.SessionUpdated, sessionId)).toBe(false);
  });

  test("with the setting off a project editor sees nothing of the owner's session", async () => {
    const { host, sessionId } = await open();
    await host.updateSession({ caller: ann, sessionId, title: "renamed" });
    expect(await heard(host, eddie, EventType.SessionUpdated, sessionId)).toBe(false);
    await host.deleteSession({ caller: ann, sessionId });
    expect(await heard(host, eddie, EventType.SessionDeleted, sessionId)).toBe(false);
  });
});
