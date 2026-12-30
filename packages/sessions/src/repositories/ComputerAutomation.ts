import type { ComputerAutomationRecord } from "../computer/State";
export interface IComputerAutomationRepository {
  get(id: string): Promise<ComputerAutomationRecord | null>;
  byRequest(kind: ComputerAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<ComputerAutomationRecord | null>;
  list(kind: ComputerAutomationRecord["kind"], sessionId: string, limit: number, afterId?: string): Promise<ComputerAutomationRecord[]>;
  approvedGrants(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "grant" }>[]>;
  pendingCaptures(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "capture" }>[]>;
  pendingActions(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "action" }>[]>;
  add(record: ComputerAutomationRecord): Promise<ComputerAutomationRecord>;
  replace(record: ComputerAutomationRecord, expectedRevision: number): Promise<boolean>;
  deleteForSession(sessionId: string): Promise<void>;
}
