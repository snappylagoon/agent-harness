import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { AiCallerKind, ComputerActionKind, ComputerGrantMode } from "@agent-harness/core";
import { prepareComputerAction } from "@agent-harness/sessions/services";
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
