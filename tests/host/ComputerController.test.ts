import { createHash } from "node:crypto";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { AiCallerKind, ComputerActionKind, ComputerGrantMode } from "@agent-harness/core";
import { getComputerRecord, prepareComputerAction } from "@agent-harness/sessions/services";
import { createClient } from "@agent-harness/client-sdk";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { Scope } from "@agent-harness/protocol/Scopes";
import { ANN, cleanup, startServer } from "../api/Support";

setDefaultTimeout(30_000);
afterEach(cleanup);
/** The receipt as the SDK takes it (the camelCase wire type, not the readonly core type). */
type WireReceipt = Parameters<ReturnType<typeof createClient>["computer"]["actions"]["receipt"]>[0]["receipt"];
const REFERENCE = { controllerInstanceId: "app_controller", controllerEpoch: 1 };
const WINDOW = { windowId: "w1", processId: 7, processCreationTime: 100 };

/** A host behind a real server, one session and one queued attach action; the app side is the SDK client. */
async function world() {
  const { host, url } = await startServer({}, { ownHost: false });
  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  const { session } = await host.createSession({ caller: ANN });
  const bind = () => client.computer.controller.bind(REFERENCE);
  await bind();
  const queued = await host.withEnv(env => prepareComputerAction(env, { caller: { ...ANN, kind: AiCallerKind.Service }, sessionId: session.id, requestId: "r1", action: { kind: ComputerActionKind.Attach, windowId: WINDOW.windowId, mode: ComputerGrantMode.Observe }, implicitConsent: true, window: WINDOW }, host.computerAutomationRelay.authority()));
  const attached = (title: string): WireReceipt => ({ kind: "attached", identity: queued.request.identity, actionId: queued.id, targetEpoch: 1, window: WINDOW, title });
  return { host, client, session, queued, bind, attached };
}

test("the controller methods and the takeover report need the computer:control scope", () => {
  const own = METHOD_LIST.filter(method => method.scope === Scope.ComputerControl);
  expect(own.map(method => method.method)).toEqual(["computer.controller.bind", "computer.controller.unbind", "computer.actions.pending", "computer.actions.claim", "computer.actions.receipt", "computer.takeover.report", "computer.captures.upload"]);
});

test("a bound controller sees the queued action, claims it once and has one receipt accepted", async () => {
  const w = await world();
  expect((await w.client.computer.actions.pending({ sessionId: w.session.id })).items).toEqual([{ actionId: w.queued.id, state: "queued" }]);
  expect(await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE })).toEqual(w.queued.request);
  expect(await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE })).toBeNull();
  expect((await w.client.computer.actions.pending({ sessionId: w.session.id })).items).toEqual([]);
  await w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Notepad") });
  await expect(w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Other title") })).rejects.toMatchObject({ code: "invalid_input" });
});

test.each([
  ["a claim", (w: Awaited<ReturnType<typeof world>>) => w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE })],
  ["a receipt", (w: Awaited<ReturnType<typeof world>>) => w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Notepad") })],
])("after unbind %s is refused version_conflict", async (_name, call) => {
  const w = await world();
  await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  await expect(call(w)).rejects.toMatchObject({ code: "version_conflict" });
});

test("a controller of another epoch cannot claim", async () => {
  const w = await world();
  await expect(w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE, controllerEpoch: 2 })).rejects.toMatchObject({ code: "version_conflict" });
});

test("a receipt that names another action is refused invalid_input", async () => {
  const w = await world();
  await expect(w.client.computer.actions.receipt({ actionId: "other", receipt: w.attached("Notepad") })).rejects.toMatchObject({ code: "invalid_input" });
});

const upload = (w: Awaited<ReturnType<typeof world>>, reference: typeof REFERENCE) => w.client.computer.captures.upload({ actionId: w.queued.id, ...reference, artifactId: "art", dataBase64: "AA==" });

test.each([
  ["the controller was unbound", async (w: Awaited<ReturnType<typeof world>>) => { await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId }); return REFERENCE; }],
  ["the epoch is another one", async () => ({ ...REFERENCE, controllerEpoch: 2 })],
])("a capture upload is refused version_conflict when %s", async (_name, change) => {
  const w = await world();
  await expect(upload(w, await change(w))).rejects.toMatchObject({ code: "version_conflict" });
});

test("a capture upload for an action that waits for no bytes is refused version_conflict", async () => {
  const w = await world();
  await expect(upload(w, REFERENCE)).rejects.toMatchObject({ code: "version_conflict" });
});

test("the screenshot consent of the person is off by default, set by the method, and cleared when the controller unbinds or another binds", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  expect(relay.screenshotsToModel).toBe(false);
  await w.client.computer.consent.screenshots({ enabled: true });
  expect(relay.screenshotsToModel).toBe(true);
  await w.client.computer.consent.screenshots({ enabled: true });
  expect(relay.screenshotsToModel).toBe(true);
  await w.client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  expect(relay.screenshotsToModel).toBe(false);
  await w.bind();
  await w.client.computer.consent.screenshots({ enabled: true });
  await w.client.computer.controller.bind({ controllerInstanceId: "other", controllerEpoch: 1 });
  expect(relay.screenshotsToModel).toBe(false);
});

/** Valid 1x1 RGBA PNG for screenshot upload verification. */
const ONE_PX_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");

test("apps does not retain a target slot and populates the relay window directory until unbind", async () => {
  const { host, url } = await startServer({}, { ownHost: false });
  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  const { session } = await host.createSession({ caller: ANN });
  await client.computer.controller.bind(REFERENCE);
  const relay = host.computerAutomationRelay;
  const serviceCaller = { ...ANN, kind: AiCallerKind.Service };

  const apps1 = await host.withEnv(env => prepareComputerAction(env, { caller: serviceCaller, sessionId: session.id, requestId: "apps1", action: { kind: ComputerActionKind.Apps } }, relay.authority()));
  const claimed1 = await client.computer.actions.claim({ actionId: apps1.id, ...REFERENCE });
  expect(claimed1).not.toBeNull();
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(0);
  await client.computer.actions.receipt({ actionId: apps1.id, receipt: { kind: "apps", identity: apps1.request.identity, actionId: apps1.id, apps: [{ windowId: WINDOW.windowId, processId: WINDOW.processId, processCreationTime: WINDOW.processCreationTime, title: "Notepad", processName: "notepad.exe" }] } });
  expect(relay.resolveWindow(WINDOW.windowId)).toEqual(WINDOW);
  expect(relay.describeWindow(WINDOW.windowId)).toEqual({ title: "Notepad", processName: "notepad.exe" });

  // a second apps and an attach using the relay-resolved window both claim cleanly
  const apps2 = await host.withEnv(env => prepareComputerAction(env, { caller: serviceCaller, sessionId: session.id, requestId: "apps2", action: { kind: ComputerActionKind.Apps } }, relay.authority()));
  expect(await client.computer.actions.claim({ actionId: apps2.id, ...REFERENCE })).not.toBeNull();
  const attach = await host.withEnv(env => prepareComputerAction(env, { caller: serviceCaller, sessionId: session.id, requestId: "att1", action: { kind: ComputerActionKind.Attach, windowId: WINDOW.windowId, mode: ComputerGrantMode.Observe }, implicitConsent: true, window: relay.resolveWindow(WINDOW.windowId) }, relay.authority()));
  expect(await client.computer.actions.claim({ actionId: attach.id, ...REFERENCE })).not.toBeNull();

  await client.computer.controller.unbind({ controllerInstanceId: REFERENCE.controllerInstanceId });
  expect(relay.resolveWindow(WINDOW.windowId)).toBeUndefined();
  expect(relay.describeWindow(WINDOW.windowId)).toBeUndefined();
});

test("a refused attach receipt and a revoked grant both release the retained target slot", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE });
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(1);
  await w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: { kind: "refused", identity: w.queued.request.identity, actionId: w.queued.id, code: "elevated_window" } });
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(0);

  // attach again on the same live grant, then revoke: reconcile releases the target slot
  const again = await w.host.withEnv(env => prepareComputerAction(env, { caller: { ...ANN, kind: AiCallerKind.Service }, sessionId: w.session.id, requestId: "r2", action: { kind: ComputerActionKind.Attach, windowId: WINDOW.windowId, mode: ComputerGrantMode.Observe }, implicitConsent: true, window: WINDOW }, relay.authority()));
  await w.client.computer.actions.claim({ actionId: again.id, ...REFERENCE });
  await w.client.computer.actions.receipt({ actionId: again.id, receipt: { kind: "attached", identity: again.request.identity, actionId: again.id, targetEpoch: 1, window: WINDOW, title: "Notepad" } });
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(1);
  const status = await w.client.computer.status({ sessionId: w.session.id });
  await w.client.computer.grants.revoke({ grantId: status.grant!.id, expectedRevision: status.grant!.revision });
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(0);
});

test("uploading a screenshot PNG commits the action to terminal and releases native capture custody", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE });
  await w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Notepad") });

  const shot = await w.host.withEnv(env => prepareComputerAction(env, { caller: { ...ANN, kind: AiCallerKind.Service }, sessionId: w.session.id, requestId: "shot1", targetId: w.queued.targetId!, action: { kind: ComputerActionKind.Screenshot, expectedTargetEpoch: 1 } }, relay.authority()));
  await w.client.computer.actions.claim({ actionId: shot.id, ...REFERENCE });
  const sha256 = createHash("sha256").update(ONE_PX_PNG).digest("hex");
  const artifactId = `cc_${shot.id}`;
  await w.client.computer.actions.receipt({ actionId: shot.id, receipt: { kind: "screenshot", identity: shot.request.identity, actionId: shot.id, targetEpoch: 1, capture: { artifactId, sha256, bytes: ONE_PX_PNG.byteLength, width: 1, height: 1, mediaType: "image/png" } } });
  expect(relay.cleanupStatus().retainedNativeCaptures).toBe(1);

  await w.client.computer.captures.upload({ actionId: shot.id, ...REFERENCE, artifactId, dataBase64: ONE_PX_PNG.toString("base64") });
  expect(relay.cleanupStatus().retainedNativeCaptures).toBe(0);
  const actionRecord = await w.host.withEnv(env => getComputerRecord(env, { caller: ANN, id: shot.id }, relay.authority()));
  const targetRecord = await w.host.withEnv(env => getComputerRecord(env, { caller: ANN, id: w.queued.targetId! }, relay.authority()));
  expect(actionRecord.kind === "action" && actionRecord.state.phase).toBe("terminal");
  expect(targetRecord.kind === "target" && targetRecord.state.phase).toBe("ready");
});

test("computer_close ends the grant so status shows no active grant and a new attach succeeds", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE });
  await w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Notepad") });
  expect((await w.client.computer.status({ sessionId: w.session.id })).grant?.state).toBe("approved");

  const close = await w.host.withEnv(env => prepareComputerAction(env, { caller: { ...ANN, kind: AiCallerKind.Service }, sessionId: w.session.id, requestId: "close1", targetId: w.queued.targetId!, action: { kind: ComputerActionKind.Close, expectedTargetEpoch: 1 } }, relay.authority()));
  await w.client.computer.actions.claim({ actionId: close.id, ...REFERENCE });
  await w.client.computer.actions.receipt({ actionId: close.id, receipt: { kind: "closed", identity: close.request.identity, actionId: close.id } });

  const after = await w.client.computer.status({ sessionId: w.session.id });
  expect(after.grant).toBeNull();
  expect(after.target).toBeNull();
  expect(relay.cleanupStatus().retainedNativeTargets).toBe(0);
});

test("an approved drive-mode attach upgrades an active observe grant on the same window", async () => {
  const w = await world();
  const relay = w.host.computerAutomationRelay;
  await w.client.computer.actions.claim({ actionId: w.queued.id, ...REFERENCE });
  await w.client.computer.actions.receipt({ actionId: w.queued.id, receipt: w.attached("Notepad") });
  expect((await w.client.computer.status({ sessionId: w.session.id })).grant?.mode).toBe("observe");

  const upgrade = await w.host.withEnv(env => prepareComputerAction(env, { caller: { ...ANN, kind: AiCallerKind.Service }, sessionId: w.session.id, requestId: "up1", action: { kind: ComputerActionKind.Attach, windowId: WINDOW.windowId, mode: ComputerGrantMode.Drive }, implicitConsent: true, window: WINDOW }, relay.authority()));
  const claimed = await w.client.computer.actions.claim({ actionId: upgrade.id, ...REFERENCE });
  expect(claimed?.authority.mode).toBe("drive");
  await w.client.computer.actions.receipt({ actionId: upgrade.id, receipt: { kind: "attached", identity: upgrade.request.identity, actionId: upgrade.id, targetEpoch: 2, window: WINDOW, title: "Notepad" } });

  const after = await w.client.computer.status({ sessionId: w.session.id });
  expect(after.grant?.mode).toBe("drive");
  expect(after.target?.phase).toBe("ready");
});
