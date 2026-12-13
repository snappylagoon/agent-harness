/** Server-side adapter contract. These receipts never mutate durable run state. */
export const ExecutorRefusalReason = {
  InvalidRequest: "invalid_request",
  IsolationUnavailable: "isolation_unavailable",
  RuntimeUnavailable: "runtime_unavailable",
} as const;
export type ExecutorRefusalReason = typeof ExecutorRefusalReason[keyof typeof ExecutorRefusalReason];

export interface ExecutorIdentity {
  runId: string;
  sessionId: string;
  attemptId: string;
  leaseEpoch: number;
}

export interface ExecutorRequest extends ExecutorIdentity {
  scriptId: string;
  revision: number;
  source: string;
  sourceSha256: string;
  inputs: Readonly<Record<string, unknown>>;
  grantHash: string;
  runtimeBundleSha256: string;
  /** Absolute UTC deadline selected by the durable owner, never by script code. */
  deadlineAt: number;
  target: "windows_local" | "linux_server";
}

export type StopReason = "cancelled" | "timed_out";
export type StopReceipt =
  | { kind: "exited"; identity: ExecutorIdentity }
  | { kind: "cleanup_unconfirmed"; identity: ExecutorIdentity };

export interface AssertionRecord {
  title: string;
  outcome: "passed" | "failed";
  durationMs: number;
}

export interface ExecutorResult {
  identity: ExecutorIdentity;
  outcome: "succeeded" | "failed" | StopReason | "lost";
  /** Execution evidence is untrusted. The durable owner chooses storage keys. */
  assertions: readonly AssertionRecord[];
  logs: string;
  resultJson: string | null;
  cleanup: "exited" | "unconfirmed";
}

export interface ExecutorHandle {
  identity: ExecutorIdentity;
  result: Promise<ExecutorResult>;
  /** Must affect the owned OS process tree, independently of its event loop. */
  cancel(reason: StopReason): Promise<StopReceipt>;
}

export type StartReceipt =
  | { kind: "refused"; reason: ExecutorRefusalReason; detail: string }
  | { kind: "started"; handle: ExecutorHandle };

export interface ManagedExecutor {
  start(request: ExecutorRequest): Promise<StartReceipt>;
}
