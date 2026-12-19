/**
 * The ACP client of the harnesses: the `AcpSession` machine, the dialects, the signal mapping, the client over a
 * process, and `AcpHarness`, which runs an ACP agent (Grok, Antigravity) as a harness.
 */
export { AcpHarness, antigravityPermissionsFor, type AcpHarnessOptions, type AntigravityPermissions } from "./AcpHarness";
export { AcpClient, AcpStartError, DEFAULT_CANCEL_TIMEOUT_MS, usageOfAcpResult, type AcpClientHandlers, type AcpClientOptions, type AcpOpened, type AcpPromptOutcome } from "./AcpClient";
export {
  AcpEffectKind,
  AcpSessionEventKind,
  AcpSessionPhase,
  INITIAL_ACP_SESSION,
  canCancel,
  canPrompt,
  isAcpSessionOver,
  reduceAcpSession,
  type AcpEffect,
  type AcpSessionEvent,
  type AcpSessionState,
  type AcpSessionStep,
} from "./AcpSession";
export { ACP_TOOL_NAMES, AcpTurnSignals, endOfStopReason, outputOfCall, permissionOutcome, toolInputOf, toolNameOfKind } from "./AcpSignals";
export { AcpAuthMethodId, AcpEnvName, GROK_DIALECT, acpChildEnvironment, agentInitializeParams, type AcpDialect } from "./Dialect";
export { ANTIGRAVITY_DIALECT, ANTIGRAVITY_VERSION_GATES, antigravityArgv, antigravityDialect, antigravityVersionGate, type AntigravityVersionGate } from "./AntigravityDialect";
export { ANTIGRAVITY_RUNTIME_BUILD_ENV, antigravityBuildEnvironment, antigravityBuildRuntime, antigravityRuntime, captureAntigravityRuntime, type AntigravityRuntime } from "./AntigravityRuntime";
export { discoverAntigravityModels, parseAntigravityAccountUsage, parseAntigravityModels, readAntigravityAccountUsage, type AntigravityAccountUsage } from "./AntigravityAccount";
