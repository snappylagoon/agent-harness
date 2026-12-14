import type { AiCaller, BrowserControllerRequest, BrowserControllerIdentity, BrowserCurrentPage, BrowserActionReceipt, BrowserNavigationAuthority, BrowserCapture, BrowserFixtureCleanupReference } from "@agent-harness/core";
import { BrowserActionPhase } from "@agent-harness/core";
export { BrowserActionPhase } from "@agent-harness/core";

export const BrowserRecordKind = { Grant: "grant", Page: "page", Action: "action", Capture: "capture" } as const;
interface BrowserRecordBase { id: string; tenant: string; sessionId: string; callerId: string; requestId: string; revision: number; createdAt: number; updatedAt: number }
export interface BrowserGrant extends BrowserRecordBase {
  kind: "grant";
  navigation: BrowserNavigationAuthority;
  screenshots: boolean;
  expiresAt: number;
  state: { phase: "approved" } | { phase: "revoked" };
}
export interface BrowserReadyPage { page: BrowserCurrentPage; snapshot: Extract<BrowserActionReceipt, { kind: "snapshot" }> | null }
export interface BrowserPage extends BrowserRecordBase {
  kind: "page"; identity: BrowserControllerIdentity;
  cleanup: { operationId: string; fixture: BrowserFixtureCleanupReference | null; phase: "retained" | "confirmed" | "unconfirmed" };
  state: { phase: "ready"; observation: BrowserReadyPage }
    | { phase: "busy"; actionId: string; prior: BrowserReadyPage | null }
    | { phase: "uncertain"; page: BrowserCurrentPage | null }
    | { phase: "closed"; reason: string };
}
export type BrowserActionState =
  | { phase: "queued" }
  | { phase: "claimed" }
  | { phase: "capture_pending"; receipt: Extract<BrowserActionReceipt, { kind: "screenshot" }> }
  | { phase: "terminal"; receipt: BrowserActionReceipt };
export interface BrowserActionRecord extends BrowserRecordBase {
  kind: "action"; pageId: string; caller: AiCaller; requestHash: string; request: BrowserControllerRequest; state: BrowserActionState;
}
export interface BrowserCaptureRecord extends BrowserRecordBase {
  kind: "capture"; pageId: string; actionId: string; candidate: BrowserCapture;
  state: { phase: "staged"; dataBase64: string } | { phase: "stored" | "ready"; blobKey: string } | { phase: "cleaned" };
}
export type BrowserAutomationRecord = BrowserGrant | BrowserPage | BrowserActionRecord | BrowserCaptureRecord;
export type BrowserActionEvent = { kind: "claim" } | { kind: "receipt"; receipt: BrowserActionReceipt } | { kind: "capture_committed" };
/** queued -> claimed -> terminal or capture_pending -> terminal; terminal/duplicate/late evidence is inert. */
export function nextBrowserAction(state: BrowserActionState, event: BrowserActionEvent): BrowserActionState {
  if (state.phase === BrowserActionPhase.Terminal) return state;
  switch (event.kind) {
    case "claim": return state.phase === BrowserActionPhase.Queued ? { phase: BrowserActionPhase.Claimed } : state;
    case "receipt": {
      if (state.phase !== BrowserActionPhase.Claimed) return state;
      return event.receipt.kind === "screenshot" ? { phase: BrowserActionPhase.CapturePending, receipt: event.receipt } : { phase: BrowserActionPhase.Terminal, receipt: event.receipt };
    }
    case "capture_committed": return state.phase === BrowserActionPhase.CapturePending ? { phase: BrowserActionPhase.Terminal, receipt: state.receipt } : state;
  }
}
