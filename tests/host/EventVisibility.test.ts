import { expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { newProject } from "@agent-harness/sessions";
import { OWNER_ONLY } from "@agent-harness/sessions/services";
import { eventInHostTenant, mayReceive } from "@agent-harness/host/methods/Events";
import type { OpsHost } from "@agent-harness/host/methods/Context";

const event = (type: string, data: Record<string, unknown>): BusEvent => ({ seq: 1, id: "synthetic", type, source: "synthetic", subject: null, time: new Date(0).toISOString(), data });

test.each([
  [EventType.UiPluginChanged, {}, true],
  [EventType.PluginEnabled, {}, true],
  [EventType.ToolGroupsChanged, { group_id: "web" }, true],
  [EventType.ToolGroupsChanged, { group_id: "web", tenant: "foreign" }, false],
  [EventType.ScriptToolsChanged, { name: "x", scope: "user", op: "create" }, true],
  [EventType.ScriptToolsChanged, { name: "x", tenant: "foreign" }, false],
  [EventType.BrowserProfilesChanged, { profile_id: "news" }, true],
  [EventType.BrowserProfilesChanged, { profile_id: "news", tenant: "foreign" }, false],
  [EventType.UiPluginChanged, { tenant: "foreign" }, false],
  [EventType.SelfEditApprovalAnswered, {}, false],
  [EventType.SelfEditApprovalAnswered, { tenant: "default" }, true],
] as const)("metadata provenance %#", (type, data, visible) => {
  expect(eventInHostTenant({ tenant: "default" }, event(type, data))).toBe(visible);
});

test.each([EventType.ProjectCreated, EventType.ProjectUpdated, EventType.ProjectDeleted])("%s checks the project owner after tenant provenance", async type => {
  const project = newProject({ id: "project", ownerId: "ann", tenant: "default", name: "Synthetic", slug: "synthetic", rootPath: "/synthetic" });
  const host = { tenant: "default", withEnv: async (run: (env: unknown) => unknown) => run({ access: OWNER_ONLY, uow: { projects: { get: async () => project }, projectPeople: { list: async () => [] } } }) } as unknown as OpsHost;
  const fact = event(type, { project_id: project.id, tenant: project.tenant, owner_id: project.ownerId });
  expect(await mayReceive(host, { id: "ann" } as never, fact)).toBe(true);
  expect(await mayReceive(host, { id: "bob" } as never, fact)).toBe(false);
  expect(await mayReceive(host, { id: "ann" } as never, { ...fact, data: { ...fact.data, tenant: "foreign" } })).toBe(false);
});

test.each([EventType.TaskFolderCreated, EventType.TaskFolderRemoved, EventType.TaskFolderChanged, EventType.ProjectWorktreesChanged])("%s checks project access by project_id after tenant provenance", async type => {
  const project = newProject({ id: "project", ownerId: "ann", tenant: "default", name: "Synthetic", slug: "synthetic", rootPath: "/synthetic" });
  const host = { tenant: "default", withEnv: async (run: (env: unknown) => unknown) => run({ access: OWNER_ONLY, uow: { projects: { get: async () => project }, projectPeople: { list: async () => [] } } }) } as unknown as OpsHost;
  const fact = event(type, { project_id: project.id, name: "t1", tenant: project.tenant });
  expect(await mayReceive(host, { id: "ann" } as never, fact)).toBe(true);
  expect(await mayReceive(host, { id: "bob" } as never, fact)).toBe(false);
  expect(await mayReceive(host, { id: "ann" } as never, { ...fact, data: { ...fact.data, tenant: "foreign" } })).toBe(false);
});
