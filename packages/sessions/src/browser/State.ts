import type { AiCaller, BrowserProfileRestriction, BrowserControllerRequest, BrowserControllerIdentity, BrowserCurrentPage, BrowserActionReceipt, BrowserNavigationAuthority, BrowserCapture, BrowserFixtureCleanupReference } from "@agent-harness/core";
import { BrowserActionPhase, BrowserHandoffReason } from "@agent-harness/core";
export { BrowserActionPhase } from "@agent-harness/core";

export const BrowserRecordKind = { Grant: "grant", Page: "page", Action: "action", Capture: "capture" } as const;
interface BrowserRecordBase { id: string; tenant: string; sessionId: string; callerId: string; requestId: string; revision: number; createdAt: number; updatedAt: number }
export interface BrowserGrant extends BrowserRecordBase {
  kind: "grant";
  navigation: BrowserNavigationAuthority;
  screenshots: boolean;
  /** Per-task domain allowlist (lowercase hostnames, `*.` wildcard); absent means every origin the navigation authority allows. */
  allowedDomains?: readonly string[];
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
    /** The page shows a login wall and waits for the person; `prior` is the last observation (snapshot included, stale on resume). */
    | { phase: "awaiting_person"; reason: typeof BrowserHandoffReason.LoginWall; prior: BrowserReadyPage | null; origin: string }
    | { phase: "closed"; reason: string };
}
export const BrowserPagePhase = { Ready: "ready", Busy: "busy", Uncertain: "uncertain", AwaitingPerson: "awaiting_person", Closed: "closed" } as const;
export type BrowserPageState = BrowserPage["state"];
export type BrowserPageEvent =
  | { kind: "login_wall_detected"; origin: string; pageEpoch?: number }
  | { kind: "person_resumed" }
  | { kind: "cancel" }
  | { kind: "closed"; reason: string };
/**
 * ready | busy --login_wall_detected--> awaiting_person --person_resumed--> ready (fresh snapshot required) or uncertain (no prior observation);
 * awaiting_person --cancel--> closed. No action is in flight while waiting, so cancel needs no uncertain outcome. `closed` is absorbing;
 * a wall reported for an older page epoch, a duplicate wall, a resume that is not waiting and any event on uncertain are inert.
 */
export function nextBrowserPage(state: BrowserPageState, event: BrowserPageEvent): BrowserPageState {
  if (state.phase === BrowserPagePhase.Closed) return state;
  switch (event.kind) {
    case "login_wall_detected": {
      if (state.phase === BrowserPagePhase.Ready) {
        if (event.pageEpoch !== undefined && event.pageEpoch !== state.observation.page.pageEpoch) return state;
        return { phase: BrowserPagePhase.AwaitingPerson, reason: BrowserHandoffReason.LoginWall, prior: state.observation, origin: event.origin };
      }
      return state.phase === BrowserPagePhase.Busy ? { phase: BrowserPagePhase.AwaitingPerson, reason: BrowserHandoffReason.LoginWall, prior: state.prior, origin: event.origin } : state;
    }
    case "person_resumed":
      if (state.phase !== BrowserPagePhase.AwaitingPerson) return state;
      // the page may have changed while the person worked: keep the page identity, drop the snapshot so every element ref is stale
      return state.prior === null ? { phase: BrowserPagePhase.Uncertain, page: null } : { phase: BrowserPagePhase.Ready, observation: { page: state.prior.page, snapshot: null } };
    case "cancel": return state.phase === BrowserPagePhase.AwaitingPerson ? { phase: BrowserPagePhase.Closed, reason: "cancelled" } : state;
    case "closed": return { phase: BrowserPagePhase.Closed, reason: event.reason };
  }
}
/** The last observed document of a page in any phase, or null before the first ready document. */
export function observedBrowserPage(state: BrowserPageState): BrowserCurrentPage | null {
  switch (state.phase) {
    case BrowserPagePhase.Ready: return state.observation.page;
    case BrowserPagePhase.Busy: case BrowserPagePhase.AwaitingPerson: return state.prior?.page ?? null;
    case BrowserPagePhase.Uncertain: return state.page;
    case BrowserPagePhase.Closed: return null;
  }
}
const LOGIN_ENTRY = /\b(sign[\s-]?in|log[\s-]?in|login)\b/i;
const PASSWORD_FIELD = /\b(pass(word|code)|palavra[\s-]?passe|senha|contrase[nñ]a|mot de passe)\b/i;
const TEXT_ENTRY_ROLES = new Set(["textbox", "searchbox", "input", "password"]);
const CONTROL_ROLES = new Set(["button", "link", "menuitem", "submit"]);
/**
 * A login wall is a password entry plus a control named sign in, log in or login (or a configured hint). Snapshot nodes carry only role and name,
 * so a password field is a text entry (or role `password`) named like one. A page with only a sign-in link and no password field is not a wall.
 */
export function detectLoginWall(nodes: readonly { readonly role: string; readonly name: string }[], hints: readonly string[] = []): boolean {
  const lowered = hints.map(hint => hint.toLowerCase()).filter(hint => hint !== "");
  const password = nodes.some(node => node.role === "password" || TEXT_ENTRY_ROLES.has(node.role) && PASSWORD_FIELD.test(node.name));
  if (!password) return false;
  return nodes.some(node => CONTROL_ROLES.has(node.role) && (LOGIN_ENTRY.test(node.name) || lowered.some(hint => node.name.toLowerCase().includes(hint))));
}
export type BrowserActionState =
  | { phase: "queued" }
  | { phase: "claimed" }
  | { phase: "capture_pending"; receipt: Extract<BrowserActionReceipt, { kind: "screenshot" }> }
  | { phase: "terminal"; receipt: BrowserActionReceipt };
export interface BrowserActionRecord extends BrowserRecordBase {
  kind: "action"; pageId: string; caller: AiCaller; requestHash: string; /** Host-set access profiles in force when the action was prepared; read again when an opened receipt names a redirect target. Absent = none. */ restriction?: BrowserProfileRestriction; request: BrowserControllerRequest; state: BrowserActionState;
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
