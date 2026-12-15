import { afterEach, expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core";
import { BrowserRefusalCode } from "@agent-harness/protocol/BrowserAutomation";
import { prepareBrowserAction, SessionForbidden } from "@agent-harness/sessions/services";
import { ANN, cleanup, startServer } from "../api/Support";
import { AcceptanceStage, AcceptanceFailure, AcceptanceFailureCode, acceptanceFailure, acceptanceReady, assertAcceptanceController, postReleaseFixture } from "../fixtures/browser-acceptance/Setup";
afterEach(cleanup);
// Server start and loopback fetches slow down under the full golden run; bound them generously, not tightly.
const LOAD_TIMEOUT_MS = 20_000;
const html = "<!doctype html><title>Disposable acceptance ordering</title>";
const reference = (epoch: number) => ({ controllerInstanceId: "acceptance_controller", controllerEpoch: epoch });
async function setup() { const { host } = await startServer({}, { ownHost: false }); const { session } = await host.createSession({ caller: ANN }); host.browserAutomationRelay.bindController(reference(1)); return { host, session, relay: host.browserAutomationRelay }; }

test("pre-release fixture loses live grant on controller drain/rotation and open refuses before any native claim", async () => {
  const { host, session, relay } = await setup();
  const fixture = await relay.createOwnedFixture({ caller: ANN, sessionId: session.id, requestId: "old_order", html, screenshots: true, expiresAt: Date.now() + 60_000 });
  await relay.closeInputs(); relay.bindController(reference(2));
  try { await host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: "old_order_open", action: { kind: "open", url: fixture.url } }, relay.authority())); throw Error("old grant unexpectedly accepted"); }
  catch (error) { expect(acceptanceFailure(error)).toEqual({ error_type: "domain_error", error_code: AiErrorCode.ForbiddenScope, fixture_code: null, native_code: null }); }
  expect(relay.cleanupStatus()).toEqual({ retainedListeners: 0, retainedPages: 0, retainedNativePages: 0, retainedNativeCaptures: 0 });
  expect(await host.withEnv(env => env.uow.browserAutomation.list("action", session.id, 200))).toHaveLength(0);
});

test("session-only readiness precedes release; fresh post-selection fixture binds queued open to current controller", async () => {
  const { host, session, relay } = await setup(); const stages: AcceptanceStage[] = [];
  expect(Object.keys(acceptanceReady(session.id, "cleanup_probe", [])).sort()).toEqual(["mode", "model", "session_id", "state", "tools"]);
  const fixture = await postReleaseFixture(host, { caller: ANN, sessionId: session.id, html }, async () => {
    expect(await host.withEnv(env => env.uow.browserAutomation.list("grant", session.id, 20))).toHaveLength(0);
    expect(relay.cleanupStatus().retainedListeners).toBe(0);
    await relay.closeInputs(); relay.bindController(reference(2));
  }, stage => stages.push(stage));
  expect(stages).toEqual([AcceptanceStage.WaitingVisibleChat, AcceptanceStage.IssuingFixture, AcceptanceStage.FixtureReady]);
  const action = await host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: "new_order_open", action: { kind: "open", url: fixture.url } }, relay.authority()));
  expect(action.request.identity).toMatchObject({ controllerInstanceId: fixture.controller.controllerInstanceId, controllerEpoch: 2, grantId: fixture.grant.id });
  expect((await fetch(fixture.url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) })).status).toBe(200);
  await relay.closeInputs(); await relay.waitForCleanup(AbortSignal.timeout(LOAD_TIMEOUT_MS));
  expect(relay.cleanupStatus().retainedListeners).toBe(0); // No native claim or native cleanup receipt in this storage fixture.
}, LOAD_TIMEOUT_MS);

test.each(["selection_refused", "controller_unavailable"] as const)("%s creates no fixture and never restores earlier authority", async boundary => {
  const { host, session, relay } = await setup();
  await expect(postReleaseFixture(host, { caller: ANN, sessionId: session.id, html }, async () => { if (boundary === "selection_refused") throw new AcceptanceFailure(AcceptanceFailureCode.ChatUnconfirmed); relay.bindController(null); }, () => {})).rejects.toThrow();
  expect(relay.cleanupStatus().retainedListeners).toBe(0);
  expect(await host.withEnv(env => env.uow.browserAutomation.list("grant", session.id, 20))).toHaveLength(0);
});

test("later controller rotation is refused rather than silently rebinding a captured acceptance reference", async () => {
  const { host, relay } = await setup(); const expected = assertAcceptanceController(host);
  await relay.closeInputs(); relay.bindController(reference(2));
  expect(() => assertAcceptanceController(host, expected)).toThrow(AcceptanceFailureCode.ControllerChanged);
});

test("rotation during actual fixture issuance refuses without restoring the retired listener or preparing an action", async () => {
  const { host, session, relay } = await setup(); const create = relay.createOwnedFixture;
  Object.defineProperty(relay, "createOwnedFixture", { configurable: true, value: async (input: Parameters<typeof create>[0]) => { const fixture = await create(input); await relay.closeInputs(); relay.bindController(reference(2)); return fixture; } });
  try { await expect(postReleaseFixture(host, { caller: ANN, sessionId: session.id, html }, async () => {}, () => {})).rejects.toThrow(AcceptanceFailureCode.ControllerChanged); }
  finally { Object.defineProperty(relay, "createOwnedFixture", { configurable: true, value: create }); }
  expect(relay.cleanupStatus().retainedListeners).toBe(0);
  expect(await host.withEnv(env => env.uow.browserAutomation.list("action", session.id, 200))).toHaveLength(0);
});

test("failure diagnostics allow only fixed codes and never raw/minified names, messages, details or getters", () => {
  const error = new SessionForbidden(AiErrorCode.ForbiddenScope, "synthetic private request", { credential: "synthetic private credential" }); error.name = "gt";
  expect(acceptanceFailure(error)).toEqual({ error_type: "domain_error", error_code: AiErrorCode.ForbiddenScope, fixture_code: null, native_code: null });
  let read = false; expect(acceptanceFailure({ get code() { read = true; return AiErrorCode.ForbiddenScope; }, name: "synthetic private name" })).toEqual({ error_type: "unexpected_error", error_code: null, fixture_code: null, native_code: null }); expect(read).toBe(false);
  expect(acceptanceFailure(new AcceptanceFailure(AcceptanceFailureCode.ControllerChanged))).toEqual({ error_type: "fixture_error", error_code: null, fixture_code: AcceptanceFailureCode.ControllerChanged, native_code: null });
  expect(acceptanceFailure(new AcceptanceFailure(AcceptanceFailureCode.OpenUnconfirmed, BrowserRefusalCode.LeaseRevoked))).toEqual({ error_type: "fixture_error", error_code: null, fixture_code: AcceptanceFailureCode.OpenUnconfirmed, native_code: BrowserRefusalCode.LeaseRevoked });
});
