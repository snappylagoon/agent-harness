import { expect, test } from "bun:test";
import { AiCallerKind, ProjectRole, type AiCaller } from "@agent-harness/core";
import { EventType, MemoryBus, isBusGap, type BusEvent, type NewEvent } from "@agent-harness/event-bus";
import { newProject, newProjectPerson } from "@agent-harness/sessions";
import { OWNER_ONLY } from "@agent-harness/sessions/services";
import { eventsView, readEventsOf } from "@agent-harness/host/methods/Events";
import type { OpsHost } from "@agent-harness/host/methods/Context";

const owner: AiCaller = { id: "owner", kind: AiCallerKind.User, name: null };
const viewer: AiCaller = { id: "viewer", kind: AiCallerKind.User, name: null };
const publicData = { project_id: "project", tenant: "default", owner_id: owner.id,
  updated_at: new Date(0).toISOString(), extra: "preserved" };
const legacy: NewEvent = {
  id: "legacy-rename", type: EventType.ProjectUpdated, source: "host", subject: "project", time: new Date(0).toISOString(),
  data: { ...publicData, actor_id: "private-actor", actor_kind: AiCallerKind.Service, operation_id: "private-operation" },
};

function fixture() {
  let member = true;
  const project = newProject({ id: "project", ownerId: owner.id, tenant: "default", name: "Shared", slug: "shared", rootPath: "/unused" });
  const env = { access: OWNER_ONLY, uow: {
    projects: { get: async (tenant: string, id: string) => tenant === project.tenant && id === project.id ? project : null },
    projectPeople: { list: async () => member ? [newProjectPerson({ projectId: project.id, person: viewer.id, role: ProjectRole.Viewer })] : [] },
  } };
  const host = { tenant: "default", kernel: { root: {} }, seams: { access: () => OWNER_ONLY },
    withEnv: async (run: (env: unknown) => unknown) => await run(env) } as unknown as OpsHost;
  return { host, bus: new MemoryBus(), revoke() { member = false; } };
}

async function nextEvent(stream: ReturnType<typeof eventsView>): Promise<BusEvent> {
  const next = await stream.next();
  if (next.done || isBusGap(next.value)) throw Error("Expected a visible event");
  return next.value;
}

for (const mode of ["read", "replay", "live"] as const) for (const actor of [owner, viewer]) {
  test(`${mode} projects old rename attribution away for ${actor.id} without changing stored data`, async () => {
    const { host, bus } = fixture();
    const abort = new AbortController();
    const stream = eventsView(host, bus, { caller: actor, types: [EventType.ProjectUpdated], signal: abort.signal,
      ...(mode === "replay" ? { after: 0 } : {}) });
    try {
      let actual: BusEvent;
      if (mode === "live") {
        const pending = nextEvent(stream);
        await bus.publish(legacy);
        actual = await pending;
      } else {
        await bus.publish(legacy);
        const stored = (await bus.read([EventType.ProjectUpdated], 0, 10)).events[0]!;
        Object.freeze(stored.data);
        Object.freeze(stored);
        actual = mode === "read"
          ? (await readEventsOf(host, bus, { caller: actor, types: [EventType.ProjectUpdated], after: 0 })).events[0]!
          : await nextEvent(stream);
      }
      const stored = (await bus.read([EventType.ProjectUpdated], 0, 10)).events[0]!;
      expect(actual).toEqual({ ...stored, data: publicData });
      expect(stored.data).toEqual(legacy.data);
      expect(actual.data).not.toBe(stored.data);
    } finally { abort.abort(); await stream.return(undefined); }
  });
}

for (const [type, source] of [
  [EventType.IssueUpdated, "host"], [EventType.ProjectPeopleChanged, "host"], [EventType.ProjectUpdated, "synthetic"],
] as const) test(`unrelated ${source} ${type} fields remain unchanged`, async () => {
  const { host, bus } = fixture();
  await bus.publish({ ...legacy, type, source });
  const stored = (await bus.read([type], 0, 10)).events[0]!;
  expect((await readEventsOf(host, bus, { caller: viewer, types: [type], after: 0 })).events).toEqual([stored]);
  const abort = new AbortController();
  const stream = eventsView(host, bus, { caller: viewer, types: [type], after: 0, signal: abort.signal });
  try { expect(await nextEvent(stream)).toEqual(stored); }
  finally { abort.abort(); await stream.return(undefined); }
});

test("revoked viewers receive no project fact through read, live delivery or replay", async () => {
  const { host, bus, revoke } = fixture();
  const abort = new AbortController();
  const types = [EventType.ProjectUpdated, EventType.UiPluginChanged];
  await bus.publish(legacy);
  const stream = eventsView(host, bus, { caller: viewer, types, after: 0, signal: abort.signal });
  let replay: ReturnType<typeof eventsView> | undefined;
  try {
    expect((await nextEvent(stream)).data).toEqual(publicData);
    revoke();
    const pending = nextEvent(stream);
    await bus.publish({ ...legacy, id: "revoked-live-rename" });
    // A public metadata sentinel proves the denied project event was consumed
    // and skipped, without using a sleep or abort to hide an authorization failure.
    await bus.publish({ type: EventType.UiPluginChanged, source: "host", subject: null, data: { tenant: "default" } });
    expect((await pending).type).toBe(EventType.UiPluginChanged);
    expect((await readEventsOf(host, bus, { caller: viewer, types: [EventType.ProjectUpdated], after: 0 })).events).toEqual([]);
    replay = eventsView(host, bus, { caller: viewer, types, after: 0, signal: abort.signal });
    expect((await nextEvent(replay)).type).toBe(EventType.UiPluginChanged);
  } finally {
    abort.abort();
    await stream.return(undefined);
    await replay?.return(undefined);
  }
});

test("foreign-tenant project facts stay denied before projection", async () => {
  const { host, bus } = fixture();
  await bus.publish({ ...legacy, data: { ...legacy.data, tenant: "foreign" } });
  expect((await readEventsOf(host, bus, { caller: owner, types: [EventType.ProjectUpdated], after: 0 })).events).toEqual([]);
});

test("replay gaps retain their original cursor information", async () => {
  const { host, bus } = fixture();
  await bus.publish(legacy);
  bus.trimTo(2);
  const abort = new AbortController();
  const stream = eventsView(host, bus, { caller: viewer, types: [EventType.ProjectUpdated], after: 0, signal: abort.signal });
  try { expect((await stream.next()).value).toEqual({ kind: "gap", floor: 2, head: 1 }); }
  finally { abort.abort(); await stream.return(undefined); }
});
