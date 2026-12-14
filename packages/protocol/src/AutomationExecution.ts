/** Pure, browser-safe execution port. No launcher, storage, paths, credentials or application authority. */
export const ExecutorRefusalReason = { InvalidRequest: "invalid_request", IsolationUnavailable: "isolation_unavailable", RuntimeUnavailable: "runtime_unavailable" } as const;
export type ExecutorRefusalReason = (typeof ExecutorRefusalReason)[keyof typeof ExecutorRefusalReason];
export const AutomationTarget = { WindowsLocal: "windows_local", LinuxServer: "linux_server" } as const;
export type AutomationTarget = (typeof AutomationTarget)[keyof typeof AutomationTarget];
export const AUTOMATION_CEILINGS = {
  durationMs: 600_000, maxPages: 4, logBytes: 2 * 1024 * 1024, resultBytes: 1024 * 1024, assertionCount: 5000,
  artifactBytes: 32 * 1024 * 1024, artifactTotalBytes: 128 * 1024 * 1024, artifactCount: 100,
  scratchBytes: 512 * 1024 * 1024, memoryBytes: 1024 * 1024 * 1024, processCount: 32, cpuCount: 2,
} as const;
export type AutomationLimits = { readonly [K in keyof typeof AUTOMATION_CEILINGS]: number };
type Capture = { readonly screenshots: boolean; readonly downloads: boolean; readonly logs: boolean };
export type AutomationCapturePolicy =
  | (Capture & { readonly kind: "standard" })
  | (Capture & { readonly kind: "sensitive_trace"; readonly authorizationId: string });
export interface AutomationExecutionPolicy {
  /** Exact normalized HTTP(S) origins. Never overrides mandatory protected-app, metadata, DNS and private-address denies. */
  readonly network: { readonly kind: "public_origins"; readonly origins: readonly string[] };
  /** Authorization only; host-owned resources supply bytes, never caller paths. */
  readonly uploadFileIds: readonly string[];
  readonly capture: AutomationCapturePolicy;
  readonly limits: AutomationLimits;
}
export interface ExecutorIdentity { runId: string; sessionId: string; attemptId: string; leaseEpoch: number }
export interface ExecutorRequest extends ExecutorIdentity {
  scriptId: string; revision: number; source: string; sourceSha256: string;
  inputs: Readonly<Record<string, unknown>>; grantHash: string; runtimeBundleSha256: string;
  deadlineAt: number; target: AutomationTarget; policy: AutomationExecutionPolicy;
}
export type StopReason = "cancelled" | "timed_out";
export type StopReceipt = { kind: "exited"; identity: ExecutorIdentity } | { kind: "cleanup_unconfirmed"; identity: ExecutorIdentity };
export type ArtifactReleaseReceipt = { kind: "released"; identity: ExecutorIdentity } | { kind: "cleanup_unconfirmed"; identity: ExecutorIdentity };
export const AutomationArtifactKind = { Screenshot: "screenshot", Trace: "trace", Download: "download", Log: "log", Result: "result" } as const;
export type AutomationArtifactKind = (typeof AutomationArtifactKind)[keyof typeof AutomationArtifactKind];
export interface ExecutorArtifactCandidate { artifactId: string; kind: AutomationArtifactKind; name: string; mediaType: string; bytes: number; sha256: string }
export interface AssertionRecord { title: string; outcome: "passed" | "failed"; durationMs: number }
export interface ExecutorResult {
  identity: ExecutorIdentity; outcome: "succeeded" | "failed" | StopReason | "lost";
  assertions: readonly AssertionRecord[]; logs: string; resultJson: string | null;
  cleanup: "exited" | "unconfirmed"; artifacts: readonly ExecutorArtifactCandidate[];
}
export interface ExecutorReadOptions { readonly maxBytes: number; readonly signal?: AbortSignal }
export interface ExecutorResources {
  /** Bound to the immutable grant and current session authority; undeclared/revoked IDs return null. */
  readUpload(fileId: string, options: ExecutorReadOptions): Promise<ReadableStream<Uint8Array> | null>;
}
export interface ExecutorHandle {
  identity: ExecutorIdentity; result: Promise<ExecutorResult>;
  /** Independent of script timers; exited must confirm the exact owned execution tree is gone. */
  cancel(reason: StopReason): Promise<StopReceipt>;
  /** Only after cleanup=exited, bounded by candidate size/host ceiling and host cancellation, until release. */
  readArtifact(artifactId: string, options: ExecutorReadOptions): Promise<ReadableStream<Uint8Array> | null>;
  /** Identity-fenced, idempotent; host calls after bounded finalization even when persistence failed. */
  releaseArtifacts(): Promise<ArtifactReleaseReceipt>;
}
export type StartReceipt = { kind: "refused"; reason: ExecutorRefusalReason; detail: string } | { kind: "started"; handle: ExecutorHandle };
export interface ManagedExecutor { start(request: ExecutorRequest, resources?: ExecutorResources): Promise<StartReceipt> }

/** Local development/private/IP-literal grants are deliberately unsupported by this public-origin policy. */
export function automationOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/" || origin.length > 2048) return null;
    if (host.startsWith("[") || host.endsWith(".") || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === "localhost" || /\.(localhost|local|internal)$/.test(host) || !host.includes(".")) return null;
    return url.origin;
  } catch { return null; }
}
export function automationPolicyValid(policy: AutomationExecutionPolicy): boolean {
  if (!policy || policy.network?.kind !== "public_origins" || !Array.isArray(policy.network.origins) || policy.network.origins.length > 32 || policy.network.origins.some(origin => typeof origin !== "string" || automationOrigin(origin) !== origin)) return false;
  if (new Set(policy.network.origins).size !== policy.network.origins.length || !Array.isArray(policy.uploadFileIds) || policy.uploadFileIds.length > 20 || policy.uploadFileIds.some(id => typeof id !== "string" || id.length < 1 || id.length > 256) || new Set(policy.uploadFileIds).size !== policy.uploadFileIds.length) return false;
  const capture = policy.capture;
  if (!capture || typeof capture.screenshots !== "boolean" || typeof capture.downloads !== "boolean" || typeof capture.logs !== "boolean" || (capture.kind !== "standard" && capture.kind !== "sensitive_trace")) return false;
  if (capture.kind === "sensitive_trace" && (typeof capture.authorizationId !== "string" || capture.authorizationId.length < 1 || capture.authorizationId.length > 256)) return false;
  return policy.limits != null && Object.entries(AUTOMATION_CEILINGS).every(([key, ceiling]) => { const value = policy.limits[key as keyof AutomationLimits]; return Number.isSafeInteger(value) && value >= 1 && value <= ceiling; });
}
