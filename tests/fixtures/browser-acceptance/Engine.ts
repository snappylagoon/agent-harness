/** Fixed task-only same-Host acceptance entry. Never a production command or public fixture/grant endpoint. */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { mkdir } from "node:fs/promises";
import { AiCallerKind, withTimeout } from "@agent-harness/core";
import { resolveModel } from "@agent-harness/plugin-providers";
import { updateSessionTypeSettings, prepareBrowserAction, getBrowserRecord } from "@agent-harness/sessions/services";
import { EventType } from "@agent-harness/event-bus";
import { serve, LAUNCH_TOKEN_ENV } from "@agent-harness/api/Serve";
import { bundledOptions } from "@agent-harness/api/Modules";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { browserToolDescriptions } from "@agent-harness/plugin-browser-tools";
import { automationCatalogueDescriptions } from "@agent-harness/host/automation/CatalogueTools";
import { browserAcceptanceArguments, browserAcceptanceServeArguments } from "./Arguments";
import { AcceptanceStage, AcceptanceFailure, AcceptanceFailureCode, acceptanceFailure, acceptanceReady, assertAcceptanceController, postReleaseFixture } from "./Setup";
import { ACCEPTANCE_PROFILE } from "./Profile";
import { materializeAcceptanceConfiguration, readAcceptanceConfiguration } from "./ModelConfiguration";
import { browserModelEvidence } from "./Evidence";
import { SessionTurnState } from "@agent-harness/sessions";

const model = ACCEPTANCE_PROFILE.model;
const names = [...Object.keys(browserToolDescriptions), ...Object.keys(automationCatalogueDescriptions)];
const html = `<!doctype html><meta charset="utf-8"><title>Owned DeepSeek browser fixture</title><h1>Owned browser acceptance</h1><label>Fixture text <input id="value" type="text"></label><button id="check">Check value</button><button id="reset">Reset text</button><p role="status" id="result">READY</p><script>const input=document.getElementById('value'),result=document.getElementById('result');document.getElementById('check').onclick=()=>{result.textContent=input.value==='orca'?'PASS: orca':'FAIL: expected orca';};document.getElementById('reset').onclick=()=>{input.value='';result.textContent='RESET';};</script>`;
const started = Date.now();
let lastStep: AcceptanceStage = AcceptanceStage.Initializing;
const progress = (step: AcceptanceStage) => { lastStep = step; console.log(JSON.stringify({ event: "browser_acceptance_progress", elapsedMs: Date.now() - started, step })); };
const heartbeat = setInterval(() => console.log(JSON.stringify({ event: "browser_acceptance_heartbeat", elapsedMs: Date.now() - started, step: lastStep })), 15000);
let running: Awaited<ReturnType<typeof serve>> = null;
let directory: string | null = null;
try {
  const fixed = (() => { try { return browserAcceptanceArguments(process.argv.slice(2)); } catch { throw new AcceptanceFailure(AcceptanceFailureCode.ActivationRefused); } })(), argv = fixed.argv;
  if (argv.includes("--check") || argv.includes("--help")) {
    // Preserve the actual managed engine preflight contract without seeding a fixture or reading provider secrets.
    await serve(browserAcceptanceServeArguments(fixed), process.env, line => console.log(line), { ...bundledOptions(), defaultAgentModel: model, defaultPlugins: dir => consumerRows(dir) as never });
    clearInterval(heartbeat); process.exit(0);
  }
  if (fixed.fixture === null || ["AGENT_HARNESS_BROWSER_ACCEPTANCE_MODE", "AGENT_HARNESS_BROWSER_ACCEPTANCE_DIR", "AGENT_HARNESS_BROWSER_ACCEPTANCE_CONFIG_DIR"].some(name => process.env[name] !== undefined)) throw new AcceptanceFailure(AcceptanceFailureCode.ActivationRefused);
  const activation = fixed.fixture, { mode, directory: taskAcceptance } = activation, taskData = fixed.dataDirectory;
  if (!taskData || !isAbsolute(taskData) || !isAbsolute(taskAcceptance)) throw new AcceptanceFailure(AcceptanceFailureCode.ActivationRefused);
  const within = relative(resolve(taskData), resolve(taskAcceptance));
  if (!within || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) throw new Error("acceptance_directory_must_be_inside_task_data");
  directory = resolve(taskAcceptance); await mkdir(directory, { recursive: true });
  progress(AcceptanceStage.Configuration);
  const modelSetup = activation.mode === "model" ? await (async () => { const captured = await readAcceptanceConfiguration(activation.configuration, directory!); return { ...captured, files: await materializeAcceptanceConfiguration(directory!, captured.configuration) }; })() : null;
  if (mode === "model" && !process.env[ACCEPTANCE_PROFILE.secretEnvironment]) throw new AcceptanceFailure(AcceptanceFailureCode.SecretUnavailable);
  process.env["AGENT_HARNESS_EXIT_ON_STDIN_CLOSE"] ??= "1";
  if (argv.some(value => value === "--agent-model" || value.startsWith("--agent-model="))) throw new Error("fixture_model_selected_by_fixed_entry_only");
  progress(AcceptanceStage.Serving);
  running = await serve(browserAcceptanceServeArguments(fixed), { ...process.env, AGENT_HARNESS_AGENT_MODEL: mode === "model" ? model : "fake:scripted" }, line => console.log(line), { ...bundledOptions(), defaultAgentModel: mode === "model" ? model : "fake:scripted", defaultPlugins: dir => consumerRows(dir) as never });
  if (running === null) throw new Error("acceptance_requires_listening_engine");
  const { host } = running;
  const launchToken = process.env[LAUNCH_TOKEN_ENV];
  if (!launchToken) throw new Error("private_task_launch_credential_required");
  progress(AcceptanceStage.Authenticating);
  const authenticated = await host.authenticate({ kind: "bearer", token: launchToken });
  if (!authenticated.ok || authenticated.tenant !== host.tenant || authenticated.caller.kind !== AiCallerKind.User) throw new Error("task_native_app_caller_unconfirmed");
  const caller = authenticated.caller; // same authenticated task person as the app, never a caller/tenant supplied by the model
  let modelCalls = 0; const wireIds: string[] = [];
  if (mode === "model") {
    progress(AcceptanceStage.ModelSetup);
    if (modelSetup === null) throw new AcceptanceFailure(AcceptanceFailureCode.ConfigurationRefused);
    await host.kernel.mount({ id: "acceptance-real-models", module: "@agent-harness/plugin-models/Catalogue", options: modelSetup.files });
    await host.kernel.mount({ id: "acceptance-real-openai", module: "@agent-harness/plugin-providers/Openai" });
    const selected = resolveModel(host.kernel.root, model);
    if (selected.id !== model || selected.providerId !== ACCEPTANCE_PROFILE.providerId || selected.provider.provider.protocol !== ACCEPTANCE_PROFILE.protocol || selected.provider.provider.credentialRef !== ACCEPTANCE_PROFILE.reference || JSON.stringify(selected.provider.provider.connection) !== JSON.stringify(ACCEPTANCE_PROFILE.connection)) throw new AcceptanceFailure(AcceptanceFailureCode.ProviderMismatch);
    const binding = selected.binding(), original = binding.stream.bind(binding);
    binding.stream = async function* (request, route, signal) { if (++modelCalls > 24) throw new AcceptanceFailure(AcceptanceFailureCode.ModelLimit); wireIds.push(String(request.model)); progress(AcceptanceStage.ModelRunning); yield* original(request, route, signal); };
  }
  progress(AcceptanceStage.SessionSetup);
  await host.withEnv(env => updateSessionTypeSettings(env, { caller, code: "chat", config: { operations: { title: { enabled: false }, memory: { enabled: false, operations: { recall: { enabled: false } } } } } }));
  const { session } = await host.createSession({ caller, title: "DeepSeek visible browser acceptance" });
  // Explicit person-owned grant and narrow session allow rules are the normal permission path for this authorized fixture.
  await host.updateSessionSettings({ caller, sessionId: session.id, config: { agent: { permissions: { mode: "manual", allow: names }, tools: { enabled: names, maxConcurrent: 1, maxAttempts: 1 }, budget: { maxSteps: 24, maxSeconds: 240, maxTotalTokens: 60000 }, generation: { text: { kind: "text", maxOutputTokens: 2048 } } } } });
  // Probation release rotates native authority. Publish only session readiness before that boundary.
  await Bun.write(resolve(directory, "ready.json"), JSON.stringify(acceptanceReady(session.id, mode, names)));
  const fixture = await postReleaseFixture(host, { caller, sessionId: session.id, html }, () => withTimeout(120, async signal => {
    while (!(await Bun.file(resolve(directory!, "start.once")).exists())) { signal.throwIfAborted(); await new Promise<void>(resolve => setTimeout(resolve, 200)); }
    signal.throwIfAborted();
  }).catch(() => { throw new AcceptanceFailure(AcceptanceFailureCode.ChatUnconfirmed); }), progress);
  if (mode === "cleanup_probe") {
    const bus = await host.bus(), after = await bus.head();
    progress(AcceptanceStage.PreparingOpen);
    const action = await host.withEnv(async env => { assertAcceptanceController(host, fixture.controller); const action = await prepareBrowserAction(env, { caller, sessionId: session.id, requestId: "trusted_cleanup_probe", action: { kind: "open", url: fixture.url } }, host.browserAutomationRelay.authority()); assertAcceptanceController(host, fixture.controller); return action; });
    progress(AcceptanceStage.WaitingOpen);
    const receipt = await withTimeout(35, async signal => {
      for await (const event of bus.subscribe([EventType.BrowserActionChanged], { after, signal })) {
        if ("kind" in event || event.data["action_id"] !== action.id) continue;
        const current = await host.withEnv(env => getBrowserRecord(env, { caller, id: action.id }, host.browserAutomationRelay.authority()));
        if (current.kind === "action" && current.state.phase === "terminal") return current.state.receipt;
      }
      return null;
    });
    if (receipt?.kind !== "opened") throw new AcceptanceFailure(AcceptanceFailureCode.OpenUnconfirmed, receipt?.kind === "refused" || receipt?.kind === "uncertain" ? receipt.code : null);
    assertAcceptanceController(host, fixture.controller);
    const grant = await host.withEnv(env => getBrowserRecord(env, { caller, id: fixture.grant.id }, host.browserAutomationRelay.authority()));
    if (grant.kind !== "grant" || grant.state.phase !== "approved" || grant.expiresAt <= Date.now() || grant.navigation.kind !== "owned_local_fixture" || !host.browserAutomationRelay.authority().fixtureLive(grant.navigation, session.id) || action.request.identity.grantId !== grant.id) throw new AcceptanceFailure(AcceptanceFailureCode.FixtureUnavailable);
    assertAcceptanceController(host, fixture.controller);
    await Bun.write(resolve(directory, "probe.opened.json"), JSON.stringify({ model_driven: false, model_calls: 0, session_id: session.id, action_id: action.id, page_id: action.pageId, outcome: "opened", grant_bound_current_controller: true, owned_listener_current: true, cleanup: host.browserAutomationRelay.cleanupStatus() }));
    progress(AcceptanceStage.Opened);
    progress(AcceptanceStage.Closing);
    await host.browserAutomationRelay.closeInputs();
    progress(AcceptanceStage.Draining);
    await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(30_000));
    await Bun.write(resolve(directory, "evidence.json"), JSON.stringify({ model_driven: false, model_calls: 0, state: "trusted_setup_probe_host_drained_parent_ack_still_required", cleanup: host.browserAutomationRelay.cleanupStatus() }));
    progress(AcceptanceStage.Verified);
  } else {
  assertAcceptanceController(host, fixture.controller);
  progress(AcceptanceStage.ModelRunning);
  const output = await withTimeout(240, async signal => {
    const cancel = () => { void host.cancelTurn({ caller, sessionId: session.id, reason: "bounded visible browser acceptance deadline" }).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    try { return await host.generate({ caller, sessionId: session.id, message: `Use the actual supported browser tools on the disposable authorized fixture ${fixture.url}. First create a TypeScript source catalogue entry describing this fixture task; saving it must not be presented as executing source. Call browser_open to open the visible in-app browser. After it returns page_id and ready page_epoch, call browser_navigate explicitly with that page_id, its observed expected_page_epoch and the exact same fixture URL, even though open already loaded that URL. This separate navigation is required coverage. Wait for its resulting ready document before browser_snapshot or input, then take a snapshot. Insert wrong into the Fixture text field, click Check value and read the actual FAIL result using a fresh snapshot. Diagnose that deterministic failure. Use the visible Reset text button, take fresh snapshots/refs as needed, insert orca, click Check value and read the actual PASS result. Save a corrected source revision as catalogue data. Capture a real viewport PNG, inspect its durable manifest with browser_capture_get, then close this owned page. Never blindly replay uncertain input. Report actual receipts/artifact ID and limitations honestly. No shell, external browser, profile/login state, arbitrary JS/evaluation or substitute execution is authorized.` }); }
    finally { signal.removeEventListener("abort", cancel); }
  });
  progress(AcceptanceStage.ReadingEvidence);
  const actions = await host.withEnv(env => env.uow.browserAutomation.list("action", session.id, 200));
  const actual = actions.filter(action => action.kind === "action");
  const snapshots = actual.flatMap(action => action.state.phase === "terminal" && action.state.receipt.kind === "snapshot" ? action.state.receipt.nodes.map(node => node.name) : []);
  const captures = await host.listBrowserCaptures({ caller, sessionId: session.id });
  for (const capture of captures.items) await host.readBrowserCapture({ caller, captureId: capture.id });
  const scripts = await host.listAutomationScripts({ caller, sessionId: session.id });
  const corrected = scripts.items.find(script => script.revision >= 2);
  const initial = corrected ? await host.getAutomationScript({ caller, scriptId: corrected.id, revision: 1 }) : null;
  const calls = await host.withEnv(env => env.uow.toolCalls.ofTurn(output.turn.id));
  const asks = await host.withEnv(env => env.uow.approvalAsks.ofRoot(session.id)), correlation = browserModelEvidence(output.turn.id, calls, actual, captures.items);
  const evidence = { model, provider_id: ACCEPTANCE_PROFILE.providerId, configuration_sha256: modelSetup?.sha256, wire_ids: wireIds, model_calls: modelCalls, tool_calls: calls.length, tool_names: correlation.tool_receipts.map(call => call.name), session_id: session.id, turn_id: output.turn.id, turn_state: output.turn.state, elapsed_ms: Date.now() - started, permission_mode: "manual_with_explicit_fixture_tool_allow_rules", preauthorized_tool_count: names.length, approval_ask_count: asks.length, ...correlation, action_receipts: actual.map(action => ({ action_id: action.id, action: action.request.action.kind, state: action.state.phase, outcome: action.state.phase === "terminal" ? action.state.receipt.kind : null })), captures: captures.items, observed_failure: snapshots.some(text => text.includes("FAIL: expected orca")), observed_pass: snapshots.some(text => text.includes("PASS: orca")), immutable_source_correction: Boolean(corrected && initial && corrected.sourceSha256 !== initial.sourceSha256), source_execution: "unavailable_not_attempted", cleanup: host.browserAutomationRelay.cleanupStatus() };
  await Bun.write(resolve(directory, "model.done.json"), JSON.stringify(evidence, null, 2));
  const required = ["open", "navigate", "snapshot", "type", "click", "screenshot", "close"];
  if (output.turn.state !== SessionTurnState.FinalAnswer || !evidence.action_tool_correlation || !evidence.observed_pass_after_failure || !evidence.capture_manifest_inspected_after_pass || !evidence.immutable_source_correction || captures.items.length === 0 || !required.every(kind => actual.some(action => action.request.action.kind === kind && action.state.phase === "terminal" && !["refused", "uncertain"].includes(action.state.receipt.kind))) || calls.length > 26 || modelCalls === 0 || wireIds.some(wire => wire !== ACCEPTANCE_PROFILE.wireId)) throw new AcceptanceFailure(AcceptanceFailureCode.EvidenceIncomplete);
  progress(AcceptanceStage.Closing);
  await host.browserAutomationRelay.closeInputs();
  progress(AcceptanceStage.Draining);
  await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(30_000));
  await Bun.write(resolve(directory, "evidence.json"), JSON.stringify({ ...evidence, cleanup: host.browserAutomationRelay.cleanupStatus(), state: "model_flow_and_host_custody_drained_parent_ack_still_required" }, null, 2));
  progress(AcceptanceStage.Verified);
  }
} catch (error) {
  const failure = { state: "failed_or_blocked", ...acceptanceFailure(error), last_step: lastStep, elapsed_ms: Date.now() - started };
  if (directory) await Bun.write(resolve(directory, "failure.json"), JSON.stringify(failure));
  console.log(JSON.stringify({ event: "browser_acceptance_failed", ...failure }));
  if (running !== null) await withTimeout(5, () => running!.host.browserAutomationRelay.closeInputs()).catch(() => { console.log(JSON.stringify({ event: "browser_acceptance_cleanup_pending" })); });
  process.exitCode = 1;
} finally {
  // Keep the private cleanup relay alive for the retained parent. Never force-kill unknown native custody.
  if (running !== null) { progress(AcceptanceStage.WaitingParent); await running.server.closed; }
  clearInterval(heartbeat);
}
