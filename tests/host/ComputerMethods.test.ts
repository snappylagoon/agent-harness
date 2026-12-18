import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { AiCallerKind, ComputerActionKind, ComputerGrantMode } from "@agent-harness/core";
import { prepareComputerAction } from "@agent-harness/sessions/services";
import { createClient } from "@agent-harness/client-sdk";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { Scope } from "@agent-harness/protocol/Scopes";
import { ANN, cleanup, startServer } from "../api/Support";

setDefaultTimeout(30_000);
afterEach(cleanup);
const REFERENCE = { controllerInstanceId: "app_controller", controllerEpoch: 1 };
const WINDOW = { windowId: "w1", processId: 7, processCreationTime: 100 };
const SERVICE = { ...ANN, kind: AiCallerKind.Service };

/** A host behind a real server, one session, one bound controller, and a grant with a queued attach action (so the target is busy). */
async function world() {
  const { host, url } = await startServer({}, { ownHost: false });
  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  const { session } = await host.createSession({ caller: ANN });
  await client.computer.controller.bind(REFERENCE);
  const queued = await host.withEnv(env => prepareComputerAction(env, { caller: SERVICE, sessionId: session.id, requestId: "r1", action: { kind: ComputerActionKind.Attach, windowId: WINDOW.windowId, mode: ComputerGrantMode.Observe }, implicitConsent: true, window: WINDOW }, host.computerAutomationRelay.authority()));
  const { grantId, targetId } = queued.request.identity;
  const attached = { kind: "attached" as const, identity: queued.request.identity, actionId: queued.id, targetEpoch: 1, window: WINDOW, title: "Notepad" };
  /** The action is claimed and answered: the target is ready. */
  const ready = async () => { await client.computer.actions.claim({ actionId: queued.id, ...REFERENCE }); await client.computer.actions.receipt({ actionId: queued.id, receipt: attached }); };
  const status = () => client.computer.status({ sessionId: session.id });
  return { host, client, session, queued, grantId, targetId, ready, status };
}

test("the new methods carry their scopes", () => {
  const scopes = Object.fromEntries(METHOD_LIST.filter(method => method.method.startsWith("computer.")).map(method => [method.method, method.scope]));
  expect(scopes).toMatchObject({ "computer.status": Scope.ComputerRead, "computer.grants.revoke": Scope.ComputerAuthorize, "computer.resume": Scope.ComputerAuthorize, "computer.takeover.report": Scope.ComputerControl });
});

test("status shows the active grant mode, its busy target and the availability", async () => {
  const w = await world();
  const status = await w.status();
  expect(status.grant).toMatchObject({ id: w.grantId, mode: "observe", state: "approved", screenshots: false });
  expect(status.target).toEqual({ id: w.targetId, phase: "busy" });
  expect(status.available).toBe(process.platform === "win32");
  if (process.platform !== "win32") expect(status.reason).toBe("os");
});

test("status without a bound controller is unavailable with no_controller and shows no live grant", async () => {
  const w = await world();
  await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  if (process.platform !== "win32") return;
  const status = await w.status();
  expect(status).toMatchObject({ available: false, reason: "no_controller", grant: null, target: null });
});

test.each([
  ["the bound instance clears the binding", "app_controller", null],
  ["an instance that is not the bound one changes nothing", "old_consumer", "app_controller"],
] as const)("unbind by %s", async (_name, asker, left) => {
  const w = await world();
  await w.client.computer.controller.unbind({ controllerInstanceId: asker });
  expect(w.host.computerAutomationRelay.authority().controller?.controllerInstanceId ?? null).toBe(left);
});

test("bind A, bind B, unbind with A leaves B bound; unbind with B clears", async () => {
  const w = await world();
  await w.client.computer.controller.bind({ controllerInstanceId: "instance_b", controllerEpoch: 1 });
  const bound = () => w.host.computerAutomationRelay.authority().controller?.controllerInstanceId ?? null;
  await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  expect(bound()).toBe("instance_b");
  await w.client.computer.controller.unbind({ controllerInstanceId: "instance_b" });
  expect(bound()).toBeNull();
});

test("the relay wait resolves when a controller binds, and gives false on timeout or abort", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  relay.bindController(null);
  const waiting = relay.waitForController(5000);
  relay.bindController(REFERENCE);
  expect(await waiting).toBe(true);
  relay.bindController(null);
  expect(await relay.waitForController(20)).toBe(false);
  const abort = new AbortController();
  const aborted = relay.waitForController(5000, abort.signal);
  abort.abort();
  expect(await aborted).toBe(false);
});

test("revoke is person only: a service caller is refused forbidden_scope and nothing changes", async () => {
  const w = await world();
  const grant = (await w.status()).grant!;
  await expect(w.host.revokeComputerGrant({ caller: SERVICE, grantId: w.grantId, expectedRevision: grant.revision })).rejects.toMatchObject({ code: "forbidden_scope" });
  expect((await w.status()).grant).toMatchObject({ state: "approved" });
});

test("revoke stops the open action and closes the target", async () => {
  const w = await world();
  const grant = (await w.status()).grant!;
  const revoked = await w.client.computer.grants.revoke({ grantId: w.grantId, expectedRevision: grant.revision });
  expect(revoked.state).toBe("revoked");
  const [action, target] = await w.host.withEnv(async env => [await env.uow.computerAutomation.get(w.queued.id), await env.uow.computerAutomation.get(w.targetId)]);
  expect(action).toMatchObject({ kind: "action", state: { phase: "terminal", receipt: { kind: "refused", code: "lease_revoked" } } });
  expect(target).toMatchObject({ kind: "target", state: { phase: "closed", reason: "revoked" } });
  expect((await w.status()).target).toBeNull();
});

test("a revoke with an old revision is refused version_conflict", async () => {
  const w = await world();
  await expect(w.client.computer.grants.revoke({ grantId: w.grantId, expectedRevision: 99 })).rejects.toMatchObject({ code: "version_conflict" });
});

test.each([
  ["user_takeover"],
  ["elevated_window"],
] as const)("a %s report makes the ready target wait for the person; a duplicate changes nothing; resume makes it ready again", async reason => {
  const w = await world();
  await w.ready();
  const waiting = await w.client.computer.takeover.report({ targetId: w.targetId, reason });
  expect(waiting).toEqual({ id: w.targetId, phase: "awaiting_person", reason });
  expect(await w.client.computer.takeover.report({ targetId: w.targetId, reason })).toEqual(waiting);
  expect((await w.status()).target).toEqual(waiting);
  expect(await w.client.computer.resume({ targetId: w.targetId })).toEqual({ id: w.targetId, phase: "ready" });
});

test("a takeover report while no controller is bound is inert", async () => {
  const w = await world();
  await w.ready();
  await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  expect(await w.client.computer.takeover.report({ targetId: w.targetId, reason: "user_takeover" })).toEqual({ id: w.targetId, phase: "ready" });
});

test("resume is person only: a service caller is refused forbidden_scope", async () => {
  const w = await world();
  await expect(w.host.resumeComputerTarget({ caller: SERVICE, targetId: w.targetId })).rejects.toMatchObject({ code: "forbidden_scope" });
});

test("a revoked grant closes a waiting target: resume no longer makes it ready", async () => {
  const w = await world();
  await w.ready();
  await w.client.computer.takeover.report({ targetId: w.targetId, reason: "user_takeover" });
  await w.client.computer.grants.revoke({ grantId: w.grantId, expectedRevision: (await w.status()).grant!.revision });
  expect(await w.client.computer.resume({ targetId: w.targetId })).toEqual({ id: w.targetId, phase: "closed" });
});

test("status with no session answers the host-wide availability and no grant or target; a bound controller makes it available on Windows", async () => {
  const { host, url } = await startServer({}, { ownHost: false });
  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  void host;
  const before = await client.computer.status({});
  expect(before).toMatchObject({ available: false, grant: null, target: null });
  expect(before.reason).toBe(process.platform === "win32" ? "no_controller" : "os");
  await client.computer.controller.bind(REFERENCE);
  const after = await client.computer.status({});
  expect(after.available).toBe(process.platform === "win32");
  expect([after.grant, after.target]).toEqual([null, null]);
});
