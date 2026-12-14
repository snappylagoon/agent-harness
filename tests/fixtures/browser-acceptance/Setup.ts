import { AiErrorCode, type AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { BrowserRefusalCode, BrowserUncertainCode, type BrowserControllerReference } from "@agent-harness/protocol/BrowserAutomation";
import { ACCEPTANCE_PROFILE } from "./Profile";

export const AcceptanceStage = {
  Initializing: "initializing", Configuration: "captured_configuration", Serving: "serving", Authenticating: "authenticating", ModelSetup: "model_setup", SessionSetup: "session_setup",
  WaitingVisibleChat: "waiting_visible_chat", IssuingFixture: "issuing_post_release_fixture", FixtureReady: "post_release_fixture_ready",
  PreparingOpen: "preparing_open", WaitingOpen: "waiting_native_open", Opened: "native_opened", ModelRunning: "model_running", ReadingEvidence: "reading_evidence",
  Closing: "closing_inputs", Draining: "draining_host_custody", Verified: "verified_host_custody", WaitingParent: "waiting_parent_stop",
} as const;
export type AcceptanceStage = (typeof AcceptanceStage)[keyof typeof AcceptanceStage];
export const AcceptanceFailureCode = {
  ActivationRefused: "fixed_acceptance_activation_refused", ConfigurationRefused: "captured_configuration_refused", SecretUnavailable: "configured_engine_secret_reference_unavailable",
  ProviderMismatch: "configured_provider_mismatch", ModelLimit: "acceptance_model_call_ceiling", EvidenceIncomplete: "positive_native_model_evidence_incomplete",
  ControllerUnavailable: "retained_native_controller_unavailable", ControllerChanged: "post_release_controller_changed",
  FixtureUnavailable: "post_release_fixture_not_current",
  ChatUnconfirmed: "visible_chat_start_unconfirmed", OpenUnconfirmed: "real_native_probe_open_unconfirmed",
} as const;
type AcceptanceFailureCode = (typeof AcceptanceFailureCode)[keyof typeof AcceptanceFailureCode];
type NativeCode = typeof BrowserRefusalCode[keyof typeof BrowserRefusalCode] | typeof BrowserUncertainCode[keyof typeof BrowserUncertainCode];
export class AcceptanceFailure extends Error { constructor(readonly fixtureCode: AcceptanceFailureCode, readonly nativeCode: NativeCode | null = null) { super(fixtureCode); } }
const domainCodes = new Set<string>(Object.values(AiErrorCode));
const fixtureCodes = new Set<string>(Object.values(AcceptanceFailureCode));
const nativeCodes = new Set<string>([...Object.values(BrowserRefusalCode), ...Object.values(BrowserUncertainCode)]);
/** Never publish minified names, exception messages/details, stacks or arbitrary error properties. */
export function acceptanceFailure(error: unknown) {
  let code: unknown, fixture: unknown, native: unknown;
  try { if (error !== null && typeof error === "object") { code = Object.getOwnPropertyDescriptor(error, "code")?.value; fixture = Object.getOwnPropertyDescriptor(error, "fixtureCode")?.value; native = Object.getOwnPropertyDescriptor(error, "nativeCode")?.value; } } catch { /* unknown exception remains opaque */ }
  const fixtureCode = error instanceof AcceptanceFailure && typeof fixture === "string" && fixtureCodes.has(fixture) ? fixture : null;
  return { error_type: fixtureCode !== null ? "fixture_error" : typeof code === "string" && domainCodes.has(code) ? "domain_error" : "unexpected_error", error_code: typeof code === "string" && domainCodes.has(code) ? code : null, fixture_code: fixtureCode, native_code: fixtureCode !== null && typeof native === "string" && nativeCodes.has(native) ? native : null };
}
export function acceptanceReady(sessionId: string, mode: "model" | "cleanup_probe", tools: readonly string[]) {
  return { session_id: sessionId, mode, model: mode === "model" ? ACCEPTANCE_PROFILE.model : null, state: "select_this_chat_then_create_start_once", tools: [...tools] };
}
type Host = Pick<IHost, "browserAutomationRelay">;
export function assertAcceptanceController(host: Host, expected?: BrowserControllerReference): BrowserControllerReference {
  const current = host.browserAutomationRelay.authority().controller;
  if (current === null) throw new AcceptanceFailure(AcceptanceFailureCode.ControllerUnavailable);
  if (expected && (current.controllerInstanceId !== expected.controllerInstanceId || current.controllerEpoch !== expected.controllerEpoch)) throw new AcceptanceFailure(AcceptanceFailureCode.ControllerChanged);
  return Object.freeze({ controllerInstanceId: current.controllerInstanceId, controllerEpoch: current.controllerEpoch });
}
/** Parent release/rotation and actual visible Chat selection must precede all listener/grant issuance. No retry/restoration. */
export async function postReleaseFixture(host: Host, input: { caller: AiCaller; sessionId: string; html: string }, selected: () => Promise<void>, stage: (value: AcceptanceStage) => void) {
  stage(AcceptanceStage.WaitingVisibleChat); await selected();
  const controller = assertAcceptanceController(host);
  stage(AcceptanceStage.IssuingFixture);
  const fixture = await host.browserAutomationRelay.createOwnedFixture({ ...input, requestId: "visible_deepseek_fixture", screenshots: true, expiresAt: Date.now() + 8 * 60_000 });
  assertAcceptanceController(host, controller);
  stage(AcceptanceStage.FixtureReady);
  return { ...fixture, controller };
}
