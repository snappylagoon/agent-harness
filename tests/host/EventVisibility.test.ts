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

test.each(Object.values(EventType).filter(type => type !== EventType.SessionDeleted))("an event with no session or project is not delivered to a non-owner non-operator: %s", async type => {
  const policy = { ...OWNER_ONLY, canConfigureTypes: (caller: { id: string }) => caller.id === "ops" };
  const root = { get: (key: string) => (key === "access" ? { policy } : undefined) };
  const host = { tenant: "default", kernel: { root }, withEnv: async (run: (env: unknown) => unknown) => run({}) } as unknown as OpsHost;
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
  const root = { get: (key: string) => (key === "access" ? { policy } : undefined) };
  const env = { access: OWNER_ONLY, uow: { sessions: { get: async () => session }, sessionProjects: { get: async () => null } } };
  const host = { tenant: "default", kernel: { root }, withEnv: async (run: (env: unknown) => unknown) => run(env) } as unknown as OpsHost;
  expect(await mayReceive(host, { id: callerId } as never, event(type, { ...data, tenant: "default" }))).toBe(expected);
});
