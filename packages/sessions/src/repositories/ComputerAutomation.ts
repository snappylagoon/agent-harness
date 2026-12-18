import type { ComputerAutomationRecord } from "../computer/State";
/** Session-owned typed desktop-window records: grants, targets, actions and captures. Same shape as the browser repository. */
export interface IComputerAutomationRepository {
  get(id: string): Promise<ComputerAutomationRecord | null>;
  byRequest(kind: ComputerAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<ComputerAutomationRecord | null>;
  list(kind: ComputerAutomationRecord["kind"], sessionId: string, limit: number): Promise<ComputerAutomationRecord[]>;
  /** The approved (not revoked) grants of the whole tenant, any session: the one-grant-per-desktop rule reads it. Expiry is judged by the caller. */
  approvedGrants(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "grant" }>[]>;
  pendingCaptures(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "capture" }>[]>;
  pendingActions(tenant: string, limit: number): Promise<Extract<ComputerAutomationRecord, { kind: "action" }>[]>;
  add(record: ComputerAutomationRecord): Promise<ComputerAutomationRecord>;
  replace(record: ComputerAutomationRecord, expectedRevision: number): Promise<boolean>;
  deleteForSession(sessionId: string): Promise<void>;
}
