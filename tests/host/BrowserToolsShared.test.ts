import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { withTimeout } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import type { AiToolOutcome } from "@agent-harness/agent/tools";
import { browserActionToolView as pluginActionToolView } from "@agent-harness/plugin-browser-tools/Tools";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { defaultContentHash } from "@agent-harness/sessions/services";
import { turnServices } from "@agent-harness/sessions/TurnServices";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { browserActionToolView, browserTools } from "../../packages/host/src/browser/Tools";
import { createBrowserAutomationPort, noteBrowserTurn } from "../../packages/host/src/browser/Port";
import { seedTurn } from "../db/support";
import { ANN, cleanup, startServer } from "../api/Support";
import { quietChat } from "./QuietChat";

// One table, run against two builders: the core `browserTools` and the factory of the `browser-tools` plugin entry. Each row must hold for both.

const url = "https://example.com/";
const PLUGIN_ENTRY = "plugin:browser-tools:browser";
const kernels: IKernel[] = [];
setDefaultTimeout(30_000);
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
  await cleanup();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Owner = ReturnType<typeof turnServices>;
/** What a row needs of a builder: one call, the visible tools and the release. */
interface Built { view: typeof browserActionToolView; invoke(call: ReturnType<typeof AiToolInvocationSchema.parse>): Promise<AiToolOutcome>; tools(): Promise<{ name: string; description: string; access: string }[]>; aclose(): Promise<void> }
interface Builder { readonly name: "core" | "plugin"; build(f: Fixture, owner: Owner, services?: Owner["services"]): Promise<Built> }

async function fixture(withController = true) {
  const { host } = await startServer({ polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 }, agent: { model: "fake:scripted", compaction: false, settings: { budget: { maxSteps: 3, maxSeconds: 10 } } } }, { ownHost: false });
  await quietChat(host); const { session } = await host.createSession({ caller: ANN });
  const relay = host.browserAutomationRelay; const controller = { controllerInstanceId: "tool_shared_fixture", controllerEpoch: 1 };
  if (withController) relay.bindController(controller);
  if (withController) await host.createBrowserGrant({ caller: ANN, sessionId: session.id, requestId: "grant", origins: ["https://example.com"], screenshots: false, expiresAt: Date.now() + 60_000 });
  return { host, session, relay, controller };
}
/** Injected candidate transport only, not a browser. */
async function nativeFixture(f: Fixture, complete: boolean) {
  const bus = await f.host.bus(), after = await bus.head(), stop = new AbortController();
  const requests: NonNullable<Awaited<ReturnType<typeof f.relay.claim>>>[] = [];
  const operation = { signal: AbortSignal.timeout(15_000), async assertCurrent() {} };
  const work = (async () => { for await (const event of bus.subscribe([EventType.BrowserActionChanged], { after, signal: stop.signal })) {
    if ("kind" in event || event.data["session_id"] !== f.session.id || event.data["state"] !== "queued") continue;
    const request = await f.relay.claim(f.controller, String(event.data["action_id"]), operation);
    if (!request) continue; requests.push(request);
    if (complete) await f.relay.receipt({ kind: "opened", identity: request.identity, actionId: request.actionId, pageEpoch: 1, documentId: "fixture_document", url, title: "injected candidate, no browser launched" }, operation);
  } })();
  return { requests, async close() { stop.abort(); await withTimeout(3, () => work); for (const request of requests) await f.relay.pageRelease({ kind: "closed", identity: request.identity, cleanupOperationId: request.cleanupOperationId, fixture: null }, operation); } };
}

const builders: Builder[] = [
  { name: "core", async build(f, owner, services = owner.services) {
    const runtime = (await browserTools(f.session, services, { relay: f.relay, bus: () => f.host.bus() }))!;
    return { view: browserActionToolView, invoke: call => runtime.invoke(call), tools: async () => (await runtime.tools(aiToolListEverything())).map(spec => ({ name: spec.tool.name, description: spec.tool.description ?? "", access: spec.access })), aclose: () => runtime.aclose() };
  } },
  { name: "plugin", async build(f, owner, services = owner.services) {
    const kernel = await bootHarness({ plugins: [{ id: "browser-tools", module: "@agent-harness/plugin-browser-tools/Tools" }] as never }); kernels.push(kernel);
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("browserAutomation", createBrowserAutomationPort({ relay: f.relay, bus: () => f.host.bus(), restriction: async () => undefined }));
    noteBrowserTurn(f.session, services);
    const entry = kernel.root.turnTools.list().find(row => row.id === PLUGIN_ENTRY)!.entry;
    const made = (await entry.factory({ id: f.session.id }, services, new AbortController().signal))!;
    return { view: pluginActionToolView as Built["view"], invoke: call => made.tools.invoke(call), tools: async () => (await made.tools.tools(aiToolListEverything())).map(spec => ({ name: spec.tool.name, description: spec.tool.description ?? "", access: spec.access })), aclose: async () => { await made.tools.aclose?.(); await made.cleanup?.(); } };
  } },
];

const callOf = (f: Fixture, callId: string, input: Record<string, unknown>, extra: { signal?: AbortSignal } = {}) =>
  AiToolInvocationSchema.parse({ callId, tool: "browser_open", input, enabled: aiToolListEverything(), caller: ANN, conversationId: f.session.id.replaceAll("-", ""), ...extra });
/** A seeded turn of the session with its owner, wrapped in the host unit. */
async function inTurn<T>(f: Fixture, work: (owner: Owner, turnId: string) => Promise<T>): Promise<T> {
  return f.host.withEnv(async env => {
    const timeline = (await env.uow.timelines.get(f.session.activeTimelineId!))!;
    const turn = await seedTurn(env.uow, f.session, timeline, 1); await env.uow.commit();
    const owner = turnServices(env, new SessionJournal(env.uow, f.session, turn), f.session.id, turn.id); owner.activate();
    try { return await work(owner, turn.id); } finally { owner.close(); }
  });
}

describe.each(builders)("browser tools shared table: $name", builder => {
  test("an opened call returns the safe projection of the stored action, keyed by the trusted call id", async () => {
    const f = await fixture(); const native = await nativeFixture(f, true);
    try { await inTurn(f, async (owner, turnId) => {
      const built = await builder.build(f, owner);
      try {
        const outcome = await built.invoke(callOf(f, "opened_call", { url }));
        if (outcome.kind !== "completed") throw Error(`expected completed, got ${JSON.stringify(outcome)}`);
        expect(JSON.parse(outcome.output)).toMatchObject({ outcome: "opened", page_epoch: 1, document_id: "fixture_document" });
        expect(outcome.output).not.toContain("controller"); expect(outcome.output).not.toContain("grant_id");
        const stored = await f.host.withEnv(env => env.uow.browserAutomation.get(native.requests[0]!.actionId));
        if (stored?.kind !== "action") throw Error("injected transport action missing");
        expect(stored.requestId).toBe(defaultContentHash({ turnId, callId: "opened_call" }));
        const nonceless = (text: string) => text.replace(/nonce=[0-9a-f]{32}/g, "nonce=N"); // the plugin may load its own copy of the fence, with its own process secret
        expect(nonceless(outcome.output)).toBe(nonceless(JSON.stringify(built.view(stored))));
      } finally { await built.aclose(); }
    }); } finally { await native.close(); }
  });

  test("the same trusted call id deduplicates, and a forged controller input fails", async () => {
    const f = await fixture(); const native = await nativeFixture(f, true);
    try { await inTurn(f, async owner => {
      const built = await builder.build(f, owner);
      try {
        const call = callOf(f, "same_trusted_call", { url });
        const first = await built.invoke(call), second = await built.invoke(call);
        expect(first).toEqual(second); expect(first.kind).toBe("completed"); expect(native.requests).toHaveLength(1);
        expect((await built.invoke({ ...call, input: { url, controller_instance_id: "forged" } })).kind).toBe("failed");
      } finally { await built.aclose(); }
    }); } finally { await native.close(); }
  });

  test.each(["failure", "cancel"] as const)("a prepare %s publishes no rolled-back action and no bus event", async ending => {
    const f = await fixture(); const bus = await f.host.bus(), head = await bus.head();
    await inTurn(f, async owner => {
      const stop = new AbortController();
      const services = { ...owner.services, run: ((scope: never, work: (env: never) => Promise<unknown>) => (owner.services.run as Function)(scope, async (borrowed: never) => { const result = await work(borrowed); if (ending === "failure") throw new Error("fixture rollback"); stop.abort(); return result; })) as Owner["services"]["run"] };
      const built = await builder.build(f, owner, services);
      try { expect((await built.invoke(callOf(f, "rollback", { url }, { signal: stop.signal }))).kind).toBe("failed"); }
      finally { await built.aclose(); }
    });
    expect(await f.host.withEnv(env => env.uow.browserAutomation.list("action", f.session.id, 200))).toEqual([]);
    expect((await bus.read([EventType.BrowserActionChanged], head, 20)).events).toEqual([]);
  });

  test("with no controller the tools are still listed and a call fails with the reason", async () => {
    const f = await fixture(false);
    await inTurn(f, async owner => {
      const built = await builder.build(f, owner);
      try {
        expect((await built.tools()).length).toBe(8);
        const outcome = await built.invoke(callOf(f, "no_controller", { url }));
        expect(outcome.kind).toBe("failed");
        expect(JSON.stringify(outcome)).toMatch(/controller|native/i);
      } finally { await built.aclose(); }
    });
  });
});

test("the two builders list the same eight tools with the same descriptions and access", async () => {
  const f = await fixture();
  const lists = await inTurn(f, async owner => {
    const out: Awaited<ReturnType<Built["tools"]>>[] = [];
    for (const builder of builders) { const built = await builder.build(f, owner); try { out.push((await built.tools()).sort((a, b) => a.name.localeCompare(b.name))); } finally { await built.aclose(); } }
    return out;
  });
  expect(lists[0]).toHaveLength(8);
  expect(lists[1]).toEqual(lists[0]!);
});
