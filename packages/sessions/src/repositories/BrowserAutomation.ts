import type { BrowserAutomationRecord } from "../browser/State";
/** Session-owned typed visible browser records, separate from arbitrary-source run lifecycle. */
export interface IBrowserAutomationRepository {
  get(id: string): Promise<BrowserAutomationRecord | null>;
  byRequest(kind: BrowserAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<BrowserAutomationRecord | null>;
  list(kind: BrowserAutomationRecord["kind"], sessionId: string, limit: number): Promise<BrowserAutomationRecord[]>;
  pendingCaptures(tenant: string, limit: number): Promise<Extract<BrowserAutomationRecord, { kind: "capture" }>[]>;
  pendingActions(tenant: string, limit: number): Promise<Extract<BrowserAutomationRecord, { kind: "action" }>[]>;
  add(record: BrowserAutomationRecord): Promise<BrowserAutomationRecord>;
  replace(record: BrowserAutomationRecord, expectedRevision: number): Promise<boolean>;
  deleteForSession(sessionId: string): Promise<void>;
}
