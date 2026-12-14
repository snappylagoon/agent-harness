import { afterEach, expect, test } from "bun:test";
import { deferred, withTimeout } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { authorizeBrowser, defaultContentHash } from "@agent-harness/sessions/services";
import { turnServices } from "@agent-harness/sessions/TurnServices";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { browserActionToolView, browserTools } from "../../packages/host/src/browser/Tools";
import { seedTurn } from "../db/support";
import { ANN, cleanup, startServer } from "../api/Support";
import { quietChat } from "./QuietChat";
afterEach(cleanup);
const url = "https://example.com/";
async function fixture() {
  let approvals = 0;
  const { host } = await startServer({ polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 }, agent: { model: "fake:scripted", compaction: false, tools: ["browser_open"], approver: async () => { approvals++; return true; }, settings: { budget: { maxSteps: 3, maxSeconds: 10 } } } }, { ownHost: false }, { cycle: false, replies: [{ tools: [{ name: "browser_open", input: { url } }] }, "transport fixture completed"] });
  await quietChat(host); const { session } = await host.createSession({ caller: ANN });
  const relay = host.browserAutomationRelay; const controller = { controllerInstanceId: "tool_transport_fixture", controllerEpoch: 1 }; relay.bindController(controller);
  await host.withEnv(env => authorizeBrowser(env, { caller: ANN, sessionId: session.id, requestId: "grant", navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: false, expiresAt: Date.now() + 60_000 }, relay.authority()));
  return { host, session, relay, controller, approvals: () => approvals };
}
/** Injected candidate transport only, not a browser or model-driven native execution proof. */
async function nativeFixture(f: Awaited<ReturnType<typeof fixture>>, complete: boolean) {
  const bus = await f.host.bus(), after = await bus.head(), stop = new AbortController(), claimed = deferred<void>();
  const requests: NonNullable<Awaited<ReturnType<typeof f.relay.claim>>>[] = [];
  const operation = { signal: AbortSignal.timeout(15_000), async assertCurrent() {} };
  const work = (async () => { for await (const event of bus.subscribe([EventType.BrowserActionChanged], { after, signal: stop.signal })) {
    if ("kind" in event || event.data["session_id"] !== f.session.id || event.data["state"] !== "queued") continue;
    const request = await f.relay.claim(f.controller, String(event.data["action_id"]), operation);
    if (!request) continue; requests.push(request); claimed.resolve();
    if (complete) await f.relay.receipt({ kind: "opened", identity: request.identity, actionId: request.actionId, pageEpoch: 1, documentId: "fixture_document", url, title: "injected candidate, no browser launched" }, operation);
  } })();
  return { claimed: claimed.promise, requests, async close() { stop.abort(); await withTimeout(3, () => work); for (const request of requests) await f.relay.pageRelease({ kind: "closed", identity: request.identity, cleanupOperationId: request.cleanupOperationId, fixture: null }, operation); } };
}
test("actual Host.generate registers approved browser tools through its live journal and returns only safe result projection", async () => {
  const f = await fixture(); const native = await nativeFixture(f, true);
  try {
    const output = await withTimeout(8, () => f.host.generate({ caller: ANN, sessionId: f.session.id, message: "exercise injected transport fixture" }));
    const calls = await f.host.withEnv(env => env.uow.toolCalls.ofTurn(output.turn.id));
    expect(calls.map(call => call.call.name)).toEqual(["browser_open"]);
    const text = calls[0]!.call.result!.output;
    expect(typeof text).toBe("string");
    expect(JSON.parse(String(text))).toMatchObject({ outcome: "opened", page_epoch: 1, document_id: "fixture_document" });
    expect(String(text)).not.toContain("controller"); expect(String(text)).not.toContain("grant_id");
    expect(f.approvals()).toBe(1); expect(native.requests).toHaveLength(1);
    const stored = await f.host.withEnv(env => env.uow.browserAutomation.get(native.requests[0]!.actionId));
    expect(stored?.requestId).toBe(defaultContentHash({ turnId: output.turn.id, callId: calls[0]!.callId }));
    if (stored?.kind !== "action") throw Error("injected transport action missing");
    expect(text).toBe(JSON.stringify(browserActionToolView(stored)));
    expect(f.host.kernel.root.tools.has("browser_open")).toBe(false);
  } finally { await native.close(); }
});
test("active turn cancellation settles claimed browser work as uncertain without waiting for native/model effects inside a unit", async () => {
  const f = await fixture(); const native = await nativeFixture(f, false);
  const running = f.host.generate({ caller: ANN, sessionId: f.session.id, message: "exercise cancellation of injected transport" });
  try {
    await withTimeout(5, () => native.claimed);
    await f.host.cancelTurn({ caller: ANN, sessionId: f.session.id });
    const output = await withTimeout(5, () => running);
    expect(output.turn.state).toBe("canceled");
    const action = await f.host.withEnv(env => env.uow.browserAutomation.get(native.requests[0]!.actionId));
    expect(action?.state).toMatchObject({ phase: "terminal", receipt: { kind: "uncertain" } });
    expect(f.relay.cleanupStatus().retainedNativePages).toBe(1);
  } finally { await native.close(); }
});
test("same trusted call ID deduplicates actual registered browser invocations within one journal generation", async () => {
  const f = await fixture(); const native = await nativeFixture(f, true);
  try { await f.host.withEnv(async env => {
    const timeline = (await env.uow.timelines.get(f.session.activeTimelineId!))!;
    const turn = await seedTurn(env.uow, f.session, timeline, 1); await env.uow.commit();
    const owner = turnServices(env, new SessionJournal(env.uow, f.session, turn), f.session.id, turn.id); owner.activate();
    const runtime = (await browserTools(f.session, owner.services, { relay: f.relay, bus: () => f.host.bus() }, ["browser_open"]))!;
    const call = AiToolInvocationSchema.parse({ callId: "same_trusted_call", tool: "browser_open", input: { url }, enabled: aiToolListEverything(), caller: ANN, conversationId: f.session.id.replaceAll("-", "") });
    try {
      const first = await runtime.invoke(call), second = await runtime.invoke(call);
      expect(first).toEqual(second); expect(first.kind).toBe("completed"); expect(native.requests).toHaveLength(1);
      expect((await runtime.invoke({ ...call, input: { url, controller_instance_id: "forged" } })).kind).toBe("failed");
    } finally { await runtime.aclose(); owner.close(); }
  }); } finally { await native.close(); }
});
test.each(["failure", "cancel"] as const)("registered browser prepare %s publishes no rolled-back command or private fact", async ending => {
  const f = await fixture(); const bus = await f.host.bus(), head = await bus.head();
  await f.host.withEnv(async env => {
    const timeline = (await env.uow.timelines.get(f.session.activeTimelineId!))!;
    const turn = await seedTurn(env.uow, f.session, timeline, 1); await env.uow.commit();
    const owner = turnServices(env, new SessionJournal(env.uow, f.session, turn), f.session.id, turn.id); owner.activate();
    const stop = new AbortController();
    const runtime = (await browserTools(f.session, { ...owner.services, run: (scope, work) => owner.services.run(scope, async borrowed => { const result = await work(borrowed); if (ending === "failure") throw new Error("fixture rollback"); stop.abort(); return result; }) }, { relay: f.relay, bus: () => f.host.bus() }, ["browser_open"]))!;
    try { expect((await runtime.invoke(AiToolInvocationSchema.parse({ callId: "rollback", tool: "browser_open", input: { url }, enabled: aiToolListEverything(), caller: ANN, conversationId: f.session.id.replaceAll("-", ""), signal: stop.signal }))).kind).toBe("failed"); }
    finally { await runtime.aclose(); owner.close(); }
  });
  expect(await f.host.withEnv(env => env.uow.browserAutomation.list("action", f.session.id, 200))).toEqual([]);
  expect((await bus.read([EventType.BrowserActionChanged], head, 20)).events).toEqual([]);
});
