import type { AiCaller, BrowserControllerRequest, BrowserControllerIdentity, BrowserCurrentPage, BrowserActionReceipt, BrowserNavigationAuthority, BrowserCapture, BrowserFixtureCleanupReference } from "@agent-harness/core";
import { BrowserActionPhase } from "@agent-harness/core";
export { BrowserActionPhase } from "@agent-harness/core";

export const BrowserRecordKind = { Grant: "grant", Page: "page", Action: "action", Capture: "capture" } as const;
interface BrowserRecordBase { id: string; tenant: string; sessionId: string; callerId: string; requestId: string; revision: number; createdAt: number; updatedAt: number }
export interface BrowserGrant extends BrowserRecordBase {
  kind: "grant";
  navigation: BrowserNavigationAuthority;
  screenshots: boolean;
  /** Captured by the trusted service, never a caller-selected controller. Legacy public grants cannot revive. */
  controller?: import("@agent-harness/core").BrowserControllerReference;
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
  kind: "capture"; pageId: string; actionId: string; identity: BrowserControllerIdentity; candidate: BrowserCapture;
  nativeRelease: "pending" | "released" | "cleanup_unconfirmed";
  state: { phase: "awaiting_bytes" } | { phase: "staged"; dataBase64: string } | { phase: "stored"; dataBase64: string; blobKey: string } | { phase: "ready"; blobKey: string } | { phase: "cleanup_pending"; blobKey: string } | { phase: "cleaned"; blobKey: string } | { phase: "discarded" };
}
export const browserCaptureId = (actionId: string): string => `bc_${actionId}`;
export type BrowserCaptureEvent = { kind: "stage"; dataBase64: string } | { kind: "store"; blobKey: string } | { kind: "commit" } | { kind: "discard" } | { kind: "abandon"; blobKey: string } | { kind: "clean" };
/** Receipt -> awaiting bytes -> staged -> stored -> ready; abandoned staging retains a cleanup key until collected. */
export function nextBrowserCapture(state: BrowserCaptureRecord["state"], event: BrowserCaptureEvent): BrowserCaptureRecord["state"] {
  switch (event.kind) {
    case "stage": return state.phase === "awaiting_bytes" ? { phase: "staged", dataBase64: event.dataBase64 } : state;
    case "store": return state.phase === "staged" || state.phase === "stored" ? { phase: "stored", dataBase64: state.dataBase64, blobKey: event.blobKey } : state;
    case "commit": return state.phase === "stored" ? { phase: "ready", blobKey: state.blobKey } : state;
    case "discard": return state.phase === "awaiting_bytes" ? { phase: "discarded" } : state;
    case "abandon": return state.phase === "staged" || state.phase === "stored" ? { phase: "cleanup_pending", blobKey: event.blobKey } : state;
    case "clean": return state.phase === "cleanup_pending" ? { phase: "cleaned", blobKey: state.blobKey } : state;
  }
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
