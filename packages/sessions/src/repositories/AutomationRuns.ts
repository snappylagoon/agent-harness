import type { AutomationRun } from "../automation/State";
import type { AutomationGrant, AutomationArtifact, AutomationArtifactWrite } from "../automation/Records";
export interface IAutomationRunRepository {
  get(id: string): Promise<AutomationRun | null>;
  byGrant(grantId: string): Promise<AutomationRun | null>;
  byRequest(tenant: string, sessionId: string, callerId: string, requestId: string): Promise<AutomationRun | null>;
  add(run: AutomationRun): Promise<AutomationRun>;
  replace(run: AutomationRun, expectedRevision: number): Promise<boolean>;
  list(sessionId: string, limit: number, cursor?: string): Promise<AutomationRun[]>;
  active(tenant: string, limit: number, cursor?: string): Promise<AutomationRun[]>;
  hasActive(sessionId: string): Promise<boolean>;
}
export interface IAutomationGrantRepository {
  get(id: string): Promise<AutomationGrant | null>;
  byRequest(tenant: string, sessionId: string, callerId: string, requestId: string): Promise<AutomationGrant | null>;
  add(grant: AutomationGrant): Promise<AutomationGrant>;
  replace(grant: AutomationGrant, expectedRevision: number): Promise<boolean>;
  list(sessionId: string, limit: number): Promise<AutomationGrant[]>;
}
export interface IAutomationArtifactRepository {
  get(id: string): Promise<AutomationArtifact | null>;
  list(runId: string): Promise<AutomationArtifact[]>;
  add(artifact: AutomationArtifact): Promise<void>;
  reserve(write: AutomationArtifactWrite): Promise<void>;
  write(id: string): Promise<AutomationArtifactWrite | null>;
  replaceWrite(write: AutomationArtifactWrite, expectedRevision: number): Promise<boolean>;
  pending(limit: number): Promise<AutomationArtifactWrite[]>;
  blobReferences(tenant: string, blobKey: string): Promise<number>;
  stagingReferences(tenant: string, sha256: string, exceptId: string): Promise<number>;
  hasPending(sessionId: string): Promise<boolean>;
  stagedUsage(runId: string, exceptId: string): Promise<{ count: number; bytes: number }>;
  deleteForSession(sessionId: string): Promise<import("../records").SessionFileBlob[]>;
}
