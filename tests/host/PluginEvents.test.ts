import { afterEach, describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType, MemoryBus, pluginDataEventType, pluginEventSource } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { PluginCapability, PluginTrust, pluginEventsView } from "@agent-harness/kernel";
import type { IPluginEventView } from "@agent-harness/kernel";
import { PluginEventsCore, MAX_PLUGIN_EVENT_BYTES } from "@agent-harness/host/PluginEvents";
import { mayPluginReceive } from "@agent-harness/host/PluginEventAccess";
import { PluginGrants } from "@agent-harness/host/PluginGrants";
import { mayReceive } from "@agent-harness/host/methods/Events";
import type { OpsHost } from "@agent-harness/host/methods/Context";
import { createStoredBus } from "../../packages/storage/src/StoredBus";
import type { StoredBus } from "../../packages/storage/src/StoredBus";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { openTestStore } from "../event-bus/StoreSupport";
import type { TestStore } from "../event-bus/StoreSupport";

// The host events service (docs/PLUGIN_CAPABILITIES.md, Events): who a plugin subscriber may be told, who a caller is told of a plugin's event,
// what a plugin may publish, the transactional publish, the end of a subscription, and the grant gate end to end.

const TENANT = "default";
const event = (type: string, data: Record<string, unknown> = {}, source = "host"): BusEvent => ({ seq: 1, id: "e", type, source, subject: null, time: new Date(0).toISOString(), data: { tenant: TENANT, ...data } });

describe("mayPluginReceive", () => {
  test.each([
    ["granted topic", ["session.**"], event("session.created"), true],
    ["ungranted topic", ["turn.**"], event("session.created"), false],
    ["foreign tenant", ["session.**"], event("session.created", { tenant: "other" }), false],
    ["no tenant, not metadata", ["session.**"], { ...event("session.created"), data: {} }, false],
    ["external webhook body", ["**"], event("external.hook.received"), false],
    ["notification", ["**"], event(EventType.NotificationCreated), false],
    ["approval asked", ["**"], event(EventType.ApprovalAsked), false],
    ["approval claimed", ["**"], event(EventType.ApprovalClaimed), false],
    ["names a recipient", ["session.**"], event("session.created", { recipient_id: "ann" }), false],
    ["own plugin event", ["plugin.me.**"], event("plugin.me.ping", {}, pluginEventSource("me")), true],
    ["other plugin, wildcard grant", ["plugin.**"], event("plugin.other.ping"), false],
    ["other plugin, id wildcard", ["plugin.*.ping"], event("plugin.other.ping"), false],
    ["other plugin, named grant", ["plugin.other.**"], event("plugin.other.ping"), true],
  ] as const)("%s", (_name, topics, given, allowed) => {
    expect(mayPluginReceive(topics, given, TENANT, "me")).toBe(allowed);
  });
});

describe("mayReceive of a plugin event", () => {
  const host = { tenant: TENANT, withEnv: async () => { throw new Error("no store: a plugin event needs no scope"); } } as unknown as OpsHost;
  const caller = { id: "bob" } as never;
  test.each([
    ["plugin source, in tenant, four segments", event("plugin.a.x.ping", {}, pluginEventSource("a")), true],
    ["plugin source, in tenant", event("plugin.a.ping", {}, pluginEventSource("a")), true],
    ["plugin source, foreign tenant", event("plugin.a.ping", { tenant: "other" }, pluginEventSource("a")), false],
  ] as const)("%s", async (_name, given, seen) => {
    expect(await mayReceive(host, caller, given)).toBe(seen);
  });
  test("a host-source four-segment type is still a data wake (needs a scope)", async () => {
    expect(await mayReceive(host, caller, event(pluginDataEventType("a", "x", "create")))).toBe(false);
  });
});

let store: TestStore | undefined;
let bus: StoredBus | undefined;
afterEach(async () => {
  await bus?.close();
  await store?.close();
  bus = undefined;
  store = undefined;
});

async function stored(): Promise<{ core: PluginEventsCore; bus: StoredBus; store: TestStore }> {
  store = await openTestStore();
  bus = await createStoredBus(store.storage, { pollMs: 50 });
  const core = new PluginEventsCore({ bus: async () => bus!, tenant: () => TENANT, grantedTopics: () => ["plugin.a.**"], isMounted: () => true });
  return { core, bus, store };
}

describe("publish", () => {
  const big = { text: "x".repeat(MAX_PLUGIN_EVENT_BYTES) };
  test.each([
    ["own prefix", "plugin.a.ping", {}, true],
    ["own prefix, deep", "plugin.a.x.y.z", {}, true],
    ["foreign prefix", "plugin.b.ping", {}, false],
    ["host type", EventType.SessionCreated, {}, false],
    ["reserved id shape", "plugin.enabled", {}, false],
    ["forged data wake", pluginDataEventType("a", "x", "create"), {}, false],
    ["wildcard", "plugin.a.**", {}, false],
    ["caller-set tenant", "plugin.a.ping", { tenant: "other" }, false],
    ["caller-set source", "plugin.a.ping", { source: "host" }, false],
    ["caller-set actor", "plugin.a.ping", { actor_id: "ann" }, false],
    ["not JSON", "plugin.a.ping", { f: () => 1 }, false],
    ["too big", "plugin.a.ping", big, false],
  ] as const)("%s", async (_name, type, data, ok) => {
    const bus = new MemoryBus();
    const core = new PluginEventsCore({ bus: async () => bus, tenant: () => TENANT, grantedTopics: () => [], isMounted: () => true });
    const done = core.publish("a", type, data as Record<string, unknown>);
    if (ok) {
      await done;
      const [published] = (await bus.read(["**"], 0, 10)).events;
      expect(published).toMatchObject({ type, source: pluginEventSource("a"), data: { tenant: TENANT } });
    } else {
      await expect(done).rejects.toThrow();
      expect((await bus.read(["**"], 0, 10)).events).toEqual([]);
    }
  });

  test.each([
    ["rollback", false],
    ["commit", true],
  ])("in a unit of work: %s", async (_name, commit) => {
    const { core, bus, store } = await stored();
    const uow = (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
    await core.publish("a", "plugin.a.ping", { n: 1 }, uow);
    if (commit) {
      await uow.commit();
    } else {
      await uow.rollback();
    }
    const events = (await bus.read(["**"], 0, 10)).events;
    expect(events.map((e) => [e.type, e.source, e.data["tenant"]])).toEqual(commit ? [["plugin.a.ping", pluginEventSource("a"), TENANT]] : []);
  });
});

describe("subscribe", () => {
  const until = async (ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !ok(); i += 1) await Bun.sleep(20);
  };
  function memory(mounted: { value: boolean } = { value: true }) {
    const bus = new MemoryBus();
    const core = new PluginEventsCore({ bus: async () => bus, tenant: () => TENANT, grantedTopics: () => ["plugin.a.**"], isMounted: () => mounted.value });
    return { bus, core, mounted };
  }

  test("delivers a frozen copy, and a thrown handler does not stop the loop", async () => {
    const { bus, core } = memory();
    const seen: IPluginEventView[] = [];
    const stop = core.subscribe("b", ["plugin.a.**"], (e) => { seen.push(e); throw new Error("boom"); });
    await Bun.sleep(30);
    await core.publish("a", "plugin.a.one", { k: 1 });
    await core.publish("a", "plugin.a.two", { k: 2 });
    await until(() => seen.length === 2);
    stop();
    expect(seen.map((e) => e.type)).toEqual(["plugin.a.one", "plugin.a.two"]);
    expect(Object.isFrozen(seen[0]) && Object.isFrozen(seen[0]?.data)).toBe(true);
    expect(core.stats().handlerErrors).toBe(2);
    expect((await bus.read(["**"], 0, 10)).events).toHaveLength(2);
  });

  test("a gap is skipped and counted", async () => {
    const bus = new MemoryBus({ retention: { maxEvents: 1 } });
    const core = new PluginEventsCore({ bus: async () => bus, tenant: () => TENANT, grantedTopics: () => ["plugin.a.**"], isMounted: () => true });
    await core.publish("a", "plugin.a.one", {});
    await core.publish("a", "plugin.a.two", {});
    const seen: string[] = [];
    const stop = core.subscribe("b", ["plugin.a.**"], (e) => seen.push(e.type), { after: 0 });
    await until(() => core.stats().gaps > 0);
    await core.publish("a", "plugin.a.three", {});
    await until(() => seen.length > 0);
    stop();
    // the lost events are not replayed: the loop goes on after the gap, from the head
    expect(seen).toEqual(["plugin.a.three"]);
    expect(core.stats().gaps).toBe(1);
  });

  test.each([
    ["the unsubscribe", (core: PluginEventsCore, stop: () => void) => stop()],
    ["the abort signal", (_core: PluginEventsCore, _stop: () => void, abort?: AbortController) => abort?.abort()],
    ["the host closing", (core: PluginEventsCore) => core.close()],
    ["the plugin unmounting", (core: PluginEventsCore) => core.endPlugin("b")],
  ] as const)("ends on %s", async (_name, end) => {
    const { core } = memory();
    const abort = new AbortController();
    const seen: string[] = [];
    const stop = core.subscribe("b", ["plugin.a.**"], (e) => seen.push(e.type), { signal: abort.signal });
    await Bun.sleep(30);
    expect(core.activeOf("b")).toBe(1);
    (end as (c: PluginEventsCore, s: () => void, a?: AbortController) => void)(core, stop, abort);
    expect(core.activeOf("b")).toBe(0);
    await core.publish("a", "plugin.a.late", {});
    await Bun.sleep(60);
    expect(seen).toEqual([]);
  });

  test("an unmounted plugin gets no more events", async () => {
    const { core, mounted } = memory();
    const seen: string[] = [];
    core.subscribe("b", ["plugin.a.**"], (e) => seen.push(e.type));
    await Bun.sleep(30);
    mounted.value = false;
    await core.publish("a", "plugin.a.late", {});
    await Bun.sleep(60);
    expect(seen).toEqual([]);
    expect(core.activeOf("b")).toBe(0);
  });
});

describe("granted plugins end to end", () => {
  const mounted = [
    { id: "pub", capabilities: [PluginCapability.EventsPublish], trust: PluginTrust.Bundled, bundle: "h" },
    { id: "sub", capabilities: [`${PluginCapability.EventsSubscribe}:plugin.pub.**`], trust: PluginTrust.Bundled, bundle: "h" },
    { id: "nope", capabilities: [`${PluginCapability.EventsSubscribe}:plugin.pub.**`, PluginCapability.EventsPublish], trust: PluginTrust.User, bundle: "h" },
  ];
  const grants = new PluginGrants({ withStore: async () => undefined, plugins: () => mounted, now: () => 0 });
  const bus = new MemoryBus();
  const core = new PluginEventsCore({ bus: async () => bus, tenant: () => TENANT, grantedTopics: (id) => grants.grantedTopics(id), isMounted: () => true });
  const view = (id: string, effective: PluginCapabilityNames) => pluginEventsView(core, { pluginId: id, effective, grantedTopics: () => grants.grantedTopics(id) });
  type PluginCapabilityNames = readonly (typeof PluginCapability)[keyof typeof PluginCapability][];

  test("a granted plugin publishes and a granted plugin receives it", async () => {
    const seen: IPluginEventView[] = [];
    const stop = view("sub", [PluginCapability.EventsSubscribe]).subscribe(["plugin.pub.**"], (e) => seen.push(e));
    await Bun.sleep(30);
    await view("pub", [PluginCapability.EventsPublish]).publish("plugin.pub.ping", { id: "1" });
    await until();
    stop();
    expect(seen.map((e) => [e.type, e.source])).toEqual([["plugin.pub.ping", pluginEventSource("pub")]]);
    async function until(): Promise<void> {
      for (let i = 0; i < 100 && seen.length === 0; i += 1) await Bun.sleep(20);
    }
  });

  test("a plugin with no grant gets capability_denied", async () => {
    const denied = (work: () => unknown) => { try { work(); } catch (error) { return (error as { code?: string }).code; } return undefined; };
    expect(denied(() => view("nope", []).subscribe(["plugin.pub.**"], () => undefined))).toBe(AiErrorCode.CapabilityDenied);
    await expect(view("nope", []).publish("plugin.nope.ping", {})).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
    expect(grants.grantedTopics("nope")).toEqual([]);
    expect(grants.grantedTopics("sub")).toEqual(["plugin.pub.**"]);
  });
});
