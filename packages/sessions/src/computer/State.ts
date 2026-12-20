import type { AiCaller, ComputerActionReceipt, ComputerCapture, ComputerControllerIdentity, ComputerControllerRequest, ComputerWindowIdentity } from "@agent-harness/core";
import { COMPUTER_CONTROLLER_LIMITS, ComputerActionPhase, ComputerGrantMode, ComputerReceiptKind, ComputerTargetPhase, ComputerTargetReason } from "@agent-harness/core";
export { ComputerActionPhase, ComputerTargetPhase } from "@agent-harness/core";

export const ComputerRecordKind = { Grant: "grant", Target: "target", Action: "action", Capture: "capture" } as const;
interface ComputerRecordBase { id: string; tenant: string; sessionId: string; callerId: string; requestId: string; revision: number; createdAt: number; updatedAt: number }

export interface ComputerGrant extends ComputerRecordBase {
  kind: "grant";
  mode: typeof ComputerGrantMode[keyof typeof ComputerGrantMode];
  window: ComputerWindowIdentity;
  screenshots: boolean;
  controller?: Pick<ComputerControllerIdentity, "controllerInstanceId" | "controllerEpoch">;
  expiresAt: number;
  state: { phase: "approved" } | { phase: "revoked" };
}

export interface ComputerCurrentTarget { targetEpoch: number; windowTitle?: string }
export interface ComputerReadyTarget { target: ComputerCurrentTarget; snapshot: Extract<ComputerActionReceipt, { kind: "snapshot" }> | null }
export interface ComputerTarget extends ComputerRecordBase {
  kind: "target"; identity: ComputerControllerIdentity;
  state: { phase: "ready"; observation: ComputerReadyTarget }
    | { phase: "busy"; actionId: string; prior: ComputerReadyTarget | null }
    | { phase: "uncertain"; target: ComputerCurrentTarget | null }
    | { phase: "awaiting_person"; reason: typeof ComputerTargetReason[keyof typeof ComputerTargetReason]; prior: ComputerReadyTarget | null }
    | { phase: "closed"; reason: string };
}
export type ComputerTargetState = ComputerTarget["state"];
export type ComputerTargetEvent =
  | { kind: "action_prepared"; actionId: string }
  | { kind: "receipt_ok"; receipt: ComputerActionReceipt }
  | { kind: "fault_after_dispatch" }
  | { kind: "takeover_detected"; targetEpoch?: number }
  | { kind: "elevated_window_focused"; targetEpoch?: number }
  | { kind: "person_resumed" }
  | { kind: "cancel" }
  | { kind: "closed"; reason: string };

const observedOf = (state: ComputerTargetState): ComputerReadyTarget | null => {
  switch (state.phase) {
    case ComputerTargetPhase.Ready: return state.observation;
    case ComputerTargetPhase.Busy: case ComputerTargetPhase.AwaitingPerson: return state.prior;
    default: return null;
  }
};
function targetOfReceipt(receipt: ComputerActionReceipt, fallback: ComputerCurrentTarget | null): ComputerCurrentTarget | null {
  switch (receipt.kind) {
    case ComputerReceiptKind.Attached: return { targetEpoch: receipt.targetEpoch, windowTitle: receipt.title };
    case ComputerReceiptKind.Snapshot: case ComputerReceiptKind.Acted: case ComputerReceiptKind.Screenshot:
      return fallback?.windowTitle === undefined ? { targetEpoch: receipt.targetEpoch } : { targetEpoch: receipt.targetEpoch, windowTitle: fallback.windowTitle };
    default: return fallback;
  }
}
export function nextComputerTarget(state: ComputerTargetState, event: ComputerTargetEvent): ComputerTargetState {
  if (state.phase === ComputerTargetPhase.Closed) return state;
  switch (event.kind) {
    case "action_prepared": return state.phase === ComputerTargetPhase.Ready ? { phase: ComputerTargetPhase.Busy, actionId: event.actionId, prior: state.observation } : state;
    case "receipt_ok": {
      if (state.phase !== ComputerTargetPhase.Busy) return state;
      const target = targetOfReceipt(event.receipt, state.prior?.target ?? null);
      if (target === null) return { phase: ComputerTargetPhase.Uncertain, target: null };
      return { phase: ComputerTargetPhase.Ready, observation: { target, snapshot: event.receipt.kind === ComputerReceiptKind.Snapshot ? event.receipt : null } };
    }
    case "fault_after_dispatch": return state.phase === ComputerTargetPhase.Busy ? { phase: ComputerTargetPhase.Uncertain, target: state.prior?.target ?? null } : state;
    case "takeover_detected": case "elevated_window_focused": {
      if (state.phase !== ComputerTargetPhase.Ready && state.phase !== ComputerTargetPhase.Busy) return state;
      const prior = observedOf(state);
      if (event.targetEpoch !== undefined && prior !== null && event.targetEpoch < prior.target.targetEpoch) return state;
      return { phase: ComputerTargetPhase.AwaitingPerson, reason: event.kind === "takeover_detected" ? ComputerTargetReason.UserTakeover : ComputerTargetReason.ElevatedWindow, prior };
    }
    case "person_resumed":
      if (state.phase !== ComputerTargetPhase.AwaitingPerson) return state;
      return state.prior === null ? { phase: ComputerTargetPhase.Uncertain, target: null } : { phase: ComputerTargetPhase.Ready, observation: { target: state.prior.target, snapshot: null } };
    case "cancel": return state.phase === ComputerTargetPhase.AwaitingPerson ? { phase: ComputerTargetPhase.Closed, reason: "cancelled" } : state;
    case "closed": return { phase: ComputerTargetPhase.Closed, reason: event.reason };
  }
}
export function observedComputerTarget(state: ComputerTargetState): ComputerCurrentTarget | null {
  return state.phase === ComputerTargetPhase.Uncertain ? state.target : observedOf(state)?.target ?? null;
}

export const ComputerGrantLiveness = { Live: "live", Revoked: "revoked", Expired: "expired", WindowGone: "window_gone", IdentityChanged: "identity_changed" } as const;
export const computerLeaseExpiresAt = (now: number): number => now + COMPUTER_CONTROLLER_LIMITS.leaseDurationMs;
export function computerGrantLiveness(grant: Pick<ComputerGrant, "window" | "expiresAt" | "state">, now: number, live: ComputerWindowIdentity | null): typeof ComputerGrantLiveness[keyof typeof ComputerGrantLiveness] {
  if (grant.state.phase === "revoked") return ComputerGrantLiveness.Revoked;
  if (now >= grant.expiresAt) return ComputerGrantLiveness.Expired;
  if (live === null || live.windowId !== grant.window.windowId) return ComputerGrantLiveness.WindowGone;
  if (live.processId !== grant.window.processId || live.processCreationTime !== grant.window.processCreationTime) return ComputerGrantLiveness.IdentityChanged;
  return ComputerGrantLiveness.Live;
}

export type ComputerActionState =
  | { phase: "queued" }
  | { phase: "claimed" }
  | { phase: "capture_pending"; receipt: Extract<ComputerActionReceipt, { kind: "screenshot" }> }
  | { phase: "terminal"; receipt: ComputerActionReceipt };
export interface ComputerActionRecord extends ComputerRecordBase {
  kind: "action";  targetId: string | null; caller: AiCaller; requestHash: string; request: ComputerControllerRequest; state: ComputerActionState;
}
export interface ComputerCaptureRecord extends ComputerRecordBase {
  kind: "capture"; targetId: string; actionId: string; identity: ComputerControllerIdentity; candidate: ComputerCapture;
  nativeRelease: "pending" | "released" | "cleanup_unconfirmed";
  state: { phase: "awaiting_bytes" } | { phase: "staged"; dataBase64: string } | { phase: "stored"; dataBase64: string; blobKey: string } | { phase: "ready"; blobKey: string } | { phase: "cleanup_pending"; blobKey: string } | { phase: "cleaned"; blobKey: string } | { phase: "discarded" };
}
export const computerCaptureId = (actionId: string): string => `cc_${actionId}`;
export type ComputerCaptureEvent = { kind: "stage"; dataBase64: string } | { kind: "store"; blobKey: string } | { kind: "commit" } | { kind: "discard" } | { kind: "abandon"; blobKey: string } | { kind: "clean" };
export function nextComputerCapture(state: ComputerCaptureRecord["state"], event: ComputerCaptureEvent): ComputerCaptureRecord["state"] {
  switch (event.kind) {
    case "stage": return state.phase === "awaiting_bytes" ? { phase: "staged", dataBase64: event.dataBase64 } : state;
    case "store": return state.phase === "staged" || state.phase === "stored" ? { phase: "stored", dataBase64: state.dataBase64, blobKey: event.blobKey } : state;
    case "commit": return state.phase === "stored" ? { phase: "ready", blobKey: state.blobKey } : state;
    case "discard": return state.phase === "awaiting_bytes" ? { phase: "discarded" } : state;
    case "abandon": return state.phase === "staged" || state.phase === "stored" ? { phase: "cleanup_pending", blobKey: event.blobKey } : state;
    case "clean": return state.phase === "cleanup_pending" ? { phase: "cleaned", blobKey: state.blobKey } : state;
  }
}
export type ComputerAutomationRecord = ComputerGrant | ComputerTarget | ComputerActionRecord | ComputerCaptureRecord;
export type ComputerActionEvent = { kind: "claim" } | { kind: "receipt"; receipt: ComputerActionReceipt } | { kind: "capture_committed" };
export function nextComputerAction(state: ComputerActionState, event: ComputerActionEvent): ComputerActionState {
  if (state.phase === ComputerActionPhase.Terminal) return state;
  switch (event.kind) {
    case "claim": return state.phase === ComputerActionPhase.Queued ? { phase: ComputerActionPhase.Claimed } : state;
    case "receipt": {
      if (state.phase !== ComputerActionPhase.Claimed) return state;
      return event.receipt.kind === ComputerReceiptKind.Screenshot ? { phase: ComputerActionPhase.CapturePending, receipt: event.receipt } : { phase: ComputerActionPhase.Terminal, receipt: event.receipt };
    }
    case "capture_committed": return state.phase === ComputerActionPhase.CapturePending ? { phase: ComputerActionPhase.Terminal, receipt: state.receipt } : state;
  }
}
