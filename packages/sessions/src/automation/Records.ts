import type { AutomationExecutionPolicy, AutomationTarget, ExecutorArtifactCandidate } from "@agent-harness/core";
export interface AutomationGrantIntent {
  scriptId: string; revision: number; sourceSha256: string; inputsHash: string; target: AutomationTarget;
  policy: AutomationExecutionPolicy & { capture: { kind: "standard"; screenshots: boolean; downloads: boolean; logs: boolean } };
  sensitiveTraceRequested: boolean; expiresAt: number;
}
export type AutomationGrantState =
  | { kind: "pending" }
  | { kind: "approved"; policy: AutomationExecutionPolicy; approvedBy: string; decidedAt: number }
  | { kind: "denied"; decidedBy: string; decidedAt: number }
  | { kind: "revoked"; revokedBy: string; revokedAt: number };
export interface AutomationGrant {
  id: string; tenant: string; sessionId: string; callerId: string; requestId: string; intentHash: string;
  intent: AutomationGrantIntent; state: AutomationGrantState; revision: number; createdAt: number;
}
export interface AutomationArtifact extends ExecutorArtifactCandidate {
  id: string; tenant: string; sessionId: string; runId: string; attemptId: string; leaseEpoch: number;
  blobKey: string; sensitive: boolean; createdAt: number;
}
export type AutomationArtifactWriteState =
  | { kind: "reserved" }
  | { kind: "stored"; blobKey: string; existed: boolean }
  | { kind: "attached"; blobKey: string }
  | { kind: "cleanup_required"; blobKey: string; reason: string }
  | { kind: "cleaned" };
export interface AutomationArtifactWrite {
  id: string; tenant: string; sessionId: string; runId: string; artifactId: string; sha256: string;
  candidate: ExecutorArtifactCandidate; attemptId: string; leaseEpoch: number;
  stagedBytes: string | null; state: AutomationArtifactWriteState; revision: number; createdAt: number;
}
