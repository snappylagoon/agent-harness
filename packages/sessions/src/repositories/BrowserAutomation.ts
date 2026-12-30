import type { BrowserAutomationRecord } from "../browser/State";
export interface IBrowserAutomationRepository {
  get(id: string): Promise<BrowserAutomationRecord | null>;
  byRequest(kind: BrowserAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<BrowserAutomationRecord | null>;
  list(kind: BrowserAutomationRecord["kind"], sessionId: string, limit: number, afterId?: string): Promise<BrowserAutomationRecord[]>;
  pendingCaptures(tenant: string, limit: number): Promise<Extract<BrowserAutomationRecord, { kind: "capture" }>[]>;
  pendingActions(tenant: string, limit: number): Promise<Extract<BrowserAutomationRecord, { kind: "action" }>[]>;
  add(record: BrowserAutomationRecord): Promise<BrowserAutomationRecord>;
  replace(record: BrowserAutomationRecord, expectedRevision: number): Promise<boolean>;
  deleteForSession(sessionId: string): Promise<void>;
}
