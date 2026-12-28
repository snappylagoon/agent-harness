import { expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { newProject } from "@agent-harness/sessions";
import { OWNER_ONLY } from "@agent-harness/sessions/services";
import { DEPLOYMENT_WIDE, eventInHostTenant, mayReceive } from "@agent-harness/host/methods/Events";
import type { OpsHost } from "@agent-harness/host/methods/Context";

const event = (type: string, data: Record<string, unknown>): BusEvent => ({ seq: 1, id: "synthetic", type, source: "synthetic", subject: null, time: new Date(0).toISOString(), data });

test.each([
  [EventType.UiPluginChanged, {}, true],
  [EventType.PluginEnabled, {}, true],
  [EventType.EmbeddingChanged, { model: "none", dimensions: null, state: "applied" }, true],
  [EventType.EmbeddingChanged, { model: "none", tenant: "foreign" }, false],
  [EventType.SystemPromptChanged, {}, true],
  [EventType.SystemPromptChanged, { tenant: "foreign" }, false],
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
  const host = { tenant: "default", kernel: { root: {} }, seams: { access: () => OWNER_ONLY }, withEnv: async (run: (env: unknown) => unknown) => run({ access: OWNER_ONLY, uow: { projects: { get: async () => project }, projectPeople: { list: async () => [] } } }) } as unknown as OpsHost;
  const fact = event(type, { project_id: project.id, tenant: project.tenant, owner_id: project.ownerId });
  expect(await mayReceive(host, { id: "ann" } as never, fact)).toBe(true);
  expect(await mayReceive(host, { id: "bob" } as never, fact)).toBe(false);
  expect(await mayReceive(host, { id: "ann" } as never, { ...fact, data: { ...fact.data, tenant: "foreign" } })).toBe(false);
});

test.each([EventType.TaskFolderCreated, EventType.TaskFolderRemoved, EventType.TaskFolderChanged, EventType.ProjectWorktreesChanged, EventType.ProjectBranchSwitched, EventType.GitWorkingTreeChanged])("%s checks project access by project_id after tenant provenance", async type => {
  const project = newProject({ id: "project", ownerId: "ann", tenant: "default", name: "Synthetic", slug: "synthetic", rootPath: "/synthetic" });
  const host = { tenant: "default", kernel: { root: {} }, seams: { access: () => OWNER_ONLY }, withEnv: async (run: (env: unknown) => unknown) => run({ access: OWNER_ONLY, uow: { projects: { get: async () => project }, projectPeople: { list: async () => [] } } }) } as unknown as OpsHost;
  const fact = event(type, { project_id: project.id, name: "t1", tenant: project.tenant });
  expect(await mayReceive(host, { id: "ann" } as never, fact)).toBe(true);
  expect(await mayReceive(host, { id: "bob" } as never, fact)).toBe(false);
  expect(await mayReceive(host, { id: "ann" } as never, { ...fact, data: { ...fact.data, tenant: "foreign" } })).toBe(false);
});

const scopeHost = (viewer: string) => {
  const project = newProject({ id: "p1", ownerId: "ann", tenant: "default", name: "Synthetic", slug: "synthetic", rootPath: "/synthetic" });
  const session = { id: "s1", tenant: "default", ownerId: "ann" };
  const access = { ...OWNER_ONLY, canView: (c: { id: string }) => c.id === viewer };
  return { tenant: "default", kernel: { root: {} }, seams: { access: () => access }, withEnv: async (run: (env: unknown) => unknown) => run({ access, uow: { projects: { get: async (_t: string, id: string) => (id === "p1" ? project : null) }, projectPeople: { list: async () => [] }, sessions: { get: async (id: string) => (id === "s1" ? session : null) }, sessionProjects: { get: async () => null } } }) } as unknown as OpsHost;
};
test.each([
  ["user", "ann", "ann", true],
  ["user", "ann", "bob", false],
  ["project", "p1", "ann", true],
  ["project", "p1", "bob", false],
  ["project", "gone", "ann", false],
  ["session", "s1", "ann", true],
  ["session", "s1", "bob", false],
  ["global", "all", "bob", true],
  ["galaxy", "x", "ann", false],
] as const)("plugin wake scope %s:%s for %s is %p", async (scopeKind, scopeId, callerId, allowed) => {
  const fact = event("plugin.notes.note.create", { tenant: "default", plugin: "notes", collection: "note", seq: 1, scope_kind: scopeKind, scope_id: scopeId });
  expect(await mayReceive(scopeHost("ann"), { id: callerId } as never, fact)).toBe(allowed);
  expect(await mayReceive(scopeHost("ann"), { id: callerId } as never, { ...fact, data: { ...fact.data, tenant: "foreign" } })).toBe(false);
});

test.each(Object.values(EventType).filter(type => type !== EventType.SessionDeleted))("an event with no session or project is not delivered to a non-owner non-operator: %s", async type => {
  const policy = { ...OWNER_ONLY, canConfigureTypes: (caller: { id: string }) => caller.id === "ops" };
  const host = { tenant: "default", kernel: { root: {} }, seams: { access: () => policy }, withEnv: async (run: (env: unknown) => unknown) => run({}) } as unknown as OpsHost;
  const fact = event(type, { tenant: "default", owner_id: "ann" });
  const wide = DEPLOYMENT_WIDE.has(type);
  expect(await mayReceive(host, { id: "bob" } as never, fact)).toBe(wide);
  expect(await mayReceive(host, { id: "ann" } as never, fact)).toBe(true);
  expect(await mayReceive(host, { id: "ops" } as never, fact)).toBe(true);
});

test.each([
  ["the recipient", EventType.NotificationCreated, { recipient_id: "ann", session_id: "s1" }, "ann", true],
  ["another person", EventType.NotificationCreated, { recipient_id: "ann", session_id: "s1" }, "bob", false],
  ["an operator, for another person's", EventType.NotificationCreated, { recipient_id: "ann", session_id: "s1" }, "ops", false],
  ["the recipient of a seen notice", EventType.NotificationSeen, { recipient_id: "ann", session_id: "s1" }, "ann", true],
  ["another person, of a seen notice", EventType.NotificationSeen, { recipient_id: "ann", session_id: "s1" }, "bob", false],
  ["an old event with no recipient: the owner of the session", EventType.NotificationCreated, { session_id: "s1" }, "ann", true],
  ["an old event with no recipient: another person", EventType.NotificationCreated, { session_id: "s1" }, "bob", false],
] as const)("notification events reach only their recipient: %s", async (_name, type, data, callerId, expected) => {
  const session = { id: "s1", ownerId: "ann", tenant: "default" };
  const policy = { ...OWNER_ONLY, canConfigureTypes: (caller: { id: string }) => caller.id === "ops" };
  const env = { access: OWNER_ONLY, uow: { sessions: { get: async () => session }, sessionProjects: { get: async () => null } } };
  const host = { tenant: "default", kernel: { root: {} }, seams: { access: () => policy }, withEnv: async (run: (env: unknown) => unknown) => run(env) } as unknown as OpsHost;
  expect(await mayReceive(host, { id: callerId } as never, event(type, { ...data, tenant: "default" }))).toBe(expected);
});
