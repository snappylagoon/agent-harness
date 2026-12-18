/** Typed control of one granted desktop window. The model never names a coordinate, selector, script, path or endpoint; it names an element ref of the last snapshot. */
import { z } from "zod";
import { fromWire, toWire } from "./case/Case";

export const ComputerActionKind = { Apps: "apps", Attach: "attach", Snapshot: "snapshot", Click: "click", Type: "type", Key: "key", Screenshot: "screenshot", Close: "close" } as const;
export const ComputerGrantMode = { Observe: "observe", Drive: "drive" } as const;
export const ComputerConsentState = { Approved: "approved", Revoked: "revoked", Expired: "expired", Unavailable: "unavailable" } as const;
/** Why `computer.status` says computer use is unavailable: an unsupported OS, an elevated host, or no connected native controller. */
export const ComputerStatusReason = { Os: "os", ElevatedHost: "elevated_host", NoController: "no_controller" } as const;
/** The reasons the native shell may report with `computer.takeover.report`: the person took over the input, or an elevated window took the focus. The other target reasons are not reported by the shell. */
export const ComputerTakeoverReport = { UserTakeover: "user_takeover", ElevatedWindow: "elevated_window" } as const;
/** The phases of a target as the status shows them. */
export const ComputerTargetPhase = { Ready: "ready", Busy: "busy", Uncertain: "uncertain", AwaitingPerson: "awaiting_person", Closed: "closed" } as const;

/** Why the target waits for the person. `login_wall` is reserved: no event produces it yet. */
export const ComputerTargetReason = { UserTakeover: "user_takeover", ElevatedWindow: "elevated_window", SecureInput: "secure_input", LoginWall: "login_wall" } as const;
export const ComputerActionPhase = { Queued: "queued", Claimed: "claimed", CapturePending: "capture_pending", Terminal: "terminal" } as const;
export const ComputerActionOutcome = { Completed: "completed", Refused: "refused", Uncertain: "uncertain" } as const;
export const ComputerReceiptKind = { Apps: "apps", Attached: "attached", Snapshot: "snapshot", Acted: "acted", Screenshot: "screenshot", Closed: "closed", Refused: "refused", Uncertain: "uncertain" } as const;
export const ComputerRefusalCode = { InvalidRequest: "invalid_request", AuthorityUnavailable: "authority_unavailable", LeaseRevoked: "lease_revoked", Expired: "expired", StaleTarget: "stale_target", StaleSnapshot: "stale_snapshot", StaleElement: "stale_element", UnsupportedTarget: "unsupported_target", CancelledBeforeDispatch: "cancelled_before_dispatch", NativeUnavailable: "native_unavailable", CaptureUnavailable: "capture_unavailable", Occluded: "occluded", NotStable: "not_stable", NotActionable: "not_actionable", Busy: "busy", AwaitingPerson: "awaiting_person", ElevatedWindow: "elevated_window", SecureInput: "secure_input", PasswordField: "password_field", ModeObserveOnly: "mode_observe_only", GateDenied: "gate_denied", ProfileRefused: "profile_refused" } as const;
export const ComputerUncertainCode = { MutationOutcomeUnknown: "mutation_outcome_unknown", CancelledAfterDispatch: "cancelled_after_dispatch" } as const;
export const COMPUTER_CONTROLLER_LIMITS = { appsListed: 50, snapshotNodes: 500, snapshotTextChars: 20_000, nameChars: 2000, typeChars: 4096, captureBytes: 16 * 1024 * 1024, captureWidth: 8192, captureHeight: 8192, capturePixels: 16_777_216, actionDurationMs: 30_000, leaseDurationMs: 600_000, typingPaceMs: 15 } as const;

const id = z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/);
const epoch = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const artifactId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const wellFormed = (max: number) => z.string().max(max).refine(text => text.isWellFormed(), "well-formed text required");

/** The binding of one granted window: the window id alone is reused by the OS, so the process id and its creation time (epoch ms) pin the process. */
export interface ComputerWindowIdentity { readonly windowId: string; readonly processId: number; readonly processCreationTime: number }
export const ComputerWindowIdentityWireSchema = z.strictObject({ window_id: id, process_id: epoch, process_creation_time: epoch });
export interface ComputerControllerIdentity { readonly tenant: string; readonly sessionId: string; readonly targetId: string; readonly controllerInstanceId: string; readonly controllerEpoch: number; readonly leaseEpoch: number; readonly grantId: string; readonly expiresAt: number }
export const ComputerControllerIdentityWireSchema = z.strictObject({ tenant: id, session_id: id, target_id: id, controller_instance_id: id, controller_epoch: epoch, lease_epoch: epoch, grant_id: id, expires_at: epoch });

export type ComputerAction =
  | { readonly kind: "apps" }
  | { readonly kind: "attach"; readonly windowId: string; readonly mode: typeof ComputerGrantMode[keyof typeof ComputerGrantMode] }
  | { readonly kind: "snapshot"; readonly expectedTargetEpoch: number; readonly maxNodes: number; readonly maxTextChars: number }
  | { readonly kind: "click"; readonly expectedTargetEpoch: number; readonly snapshotId: string; readonly elementRef: string }
  | { readonly kind: "type"; readonly expectedTargetEpoch: number; readonly snapshotId: string; readonly elementRef: string; readonly text: string }
  | { readonly kind: "key"; readonly expectedTargetEpoch: number; readonly key: string }
  | { readonly kind: "screenshot"; readonly expectedTargetEpoch: number }
  | { readonly kind: "close"; readonly expectedTargetEpoch: number };
const target = { expected_target_epoch: epoch };
const element = { ...target, snapshot_id: id, element_ref: id };
export const ComputerActionWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(ComputerActionKind.Apps) }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Attach), window_id: id, mode: z.enum(ComputerGrantMode) }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Snapshot), ...target, max_nodes: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.snapshotNodes), max_text_chars: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.snapshotTextChars) }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Click), ...element }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Type), ...element, text: wellFormed(COMPUTER_CONTROLLER_LIMITS.typeChars) }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Key), ...target, key: z.string().min(1).max(64).refine(key => key.isWellFormed()) }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Screenshot), ...target }),
  z.strictObject({ kind: z.literal(ComputerActionKind.Close), ...target }),
]);

export interface ComputerControllerRequest { readonly identity: ComputerControllerIdentity; readonly actionId: string; readonly deadlineAt: number; readonly authority: { readonly mode: typeof ComputerGrantMode[keyof typeof ComputerGrantMode]; readonly screenshots: boolean; readonly window: ComputerWindowIdentity }; readonly action: ComputerAction }
const DRIVE_ACTIONS: readonly string[] = [ComputerActionKind.Click, ComputerActionKind.Type, ComputerActionKind.Key];
export const ComputerControllerRequestWireSchema = z.strictObject({ identity: ComputerControllerIdentityWireSchema, action_id: id, deadline_at: epoch, authority: z.strictObject({ mode: z.enum(ComputerGrantMode), screenshots: z.boolean(), window: ComputerWindowIdentityWireSchema }), action: ComputerActionWireSchema }).superRefine((request, context) => {
  if (request.deadline_at > request.identity.expires_at) context.addIssue({ code: "custom", message: "action deadline exceeds authority expiry" });
  const observeOnly = request.authority.mode === ComputerGrantMode.Observe;
  if (observeOnly && DRIVE_ACTIONS.includes(request.action.kind)) context.addIssue({ code: "custom", message: "the grant is observe only" });
  if (observeOnly && request.action.kind === ComputerActionKind.Attach && request.action.mode === ComputerGrantMode.Drive) context.addIssue({ code: "custom", message: "the grant is observe only" });
  if (request.action.kind === ComputerActionKind.Screenshot && !request.authority.screenshots) context.addIssue({ code: "custom", message: "screenshot capture is not authorized" });
});

export interface ComputerSnapshotNode { readonly elementRef: string; readonly role: string; readonly name: string; readonly value?: string }
export interface ComputerApp { readonly windowId: string; readonly processId: number; readonly title: string; readonly processName: string }
export interface ComputerCapture { readonly artifactId: string; readonly sha256: string; readonly bytes: number; readonly width: number; readonly height: number; readonly mediaType: "image/png" }
export const ComputerCaptureWireSchema = z.strictObject({ artifact_id: artifactId, sha256: hash, bytes: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureBytes), width: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureWidth), height: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureHeight), media_type: z.literal("image/png") }).refine(capture => capture.width * capture.height <= COMPUTER_CONTROLLER_LIMITS.capturePixels, "capture pixel ceiling exceeded");

type ReceiptIdentity = { readonly identity: ComputerControllerIdentity; readonly actionId: string };
export type ComputerActionReceipt = ReceiptIdentity & (
  | { readonly kind: "apps"; readonly apps: readonly ComputerApp[] }
  | { readonly kind: "attached"; readonly targetEpoch: number; readonly window: ComputerWindowIdentity; readonly title: string }
  | { readonly kind: "snapshot"; readonly targetEpoch: number; readonly snapshotId: string; readonly nodes: readonly ComputerSnapshotNode[]; readonly truncated: boolean }
  | { readonly kind: "acted"; readonly targetEpoch: number }
  | { readonly kind: "screenshot"; readonly targetEpoch: number; readonly capture: ComputerCapture }
  | { readonly kind: "closed" }
  | { readonly kind: "refused"; readonly code: typeof ComputerRefusalCode[keyof typeof ComputerRefusalCode] }
  | { readonly kind: "uncertain"; readonly code: typeof ComputerUncertainCode[keyof typeof ComputerUncertainCode] }
);
const receipt = { identity: ComputerControllerIdentityWireSchema, action_id: id };
const node = z.strictObject({ element_ref: id, role: z.string().max(64), name: z.string().max(COMPUTER_CONTROLLER_LIMITS.nameChars), value: z.string().max(COMPUTER_CONTROLLER_LIMITS.nameChars).optional() });
const app = z.strictObject({ window_id: id, process_id: epoch, title: z.string().max(COMPUTER_CONTROLLER_LIMITS.nameChars), process_name: z.string().max(256) });
export const ComputerActionReceiptWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Apps), apps: z.array(app).max(COMPUTER_CONTROLLER_LIMITS.appsListed) }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Attached), target_epoch: epoch, window: ComputerWindowIdentityWireSchema, title: z.string().max(COMPUTER_CONTROLLER_LIMITS.nameChars) }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Snapshot), target_epoch: epoch, snapshot_id: id, nodes: z.array(node).max(COMPUTER_CONTROLLER_LIMITS.snapshotNodes), truncated: z.boolean() }).refine(value => value.nodes.reduce((sum, item) => sum + item.role.length + item.name.length + (item.value?.length ?? 0), 0) <= COMPUTER_CONTROLLER_LIMITS.snapshotTextChars, "snapshot text ceiling exceeded"),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Acted), target_epoch: epoch }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Screenshot), target_epoch: epoch, capture: ComputerCaptureWireSchema }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Closed) }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Refused), code: z.enum(ComputerRefusalCode) }),
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Uncertain), code: z.enum(ComputerUncertainCode) }),
]);

/** What the engine can do on this machine; the engine reports it, the host never assumes it. */
export interface ComputerCapabilityFlags { readonly snapshot: boolean; readonly click: boolean; readonly type: boolean; readonly key: boolean; readonly screenshot: boolean; readonly elevatedDetection: boolean; readonly takeoverDetection: boolean }
export const ComputerCapabilityFlagsWireSchema = z.strictObject({ snapshot: z.boolean(), click: z.boolean(), type: z.boolean(), key: z.boolean(), screenshot: z.boolean(), elevated_detection: z.boolean(), takeover_detection: z.boolean() });

/** The wire schemas own strict parsing; these adapters detach values through the existing casing owner. */
export function computerControllerRequest(value: unknown): ComputerControllerRequest {
  const parsed = ComputerControllerRequestWireSchema.parse(toWire(ComputerControllerRequestWireSchema, value));
  const request = fromWire(ComputerControllerRequestWireSchema, parsed) as ComputerControllerRequest;
  Object.freeze(request.identity); Object.freeze(request.action); Object.freeze(request.authority.window);
  Object.freeze(request.authority); return Object.freeze(request);
}
export function computerActionReceipt(value: unknown): ComputerActionReceipt {
  return fromWire(ComputerActionReceiptWireSchema, ComputerActionReceiptWireSchema.parse(toWire(ComputerActionReceiptWireSchema, value))) as ComputerActionReceipt;
}
export function computerCapabilityFlags(value: unknown): ComputerCapabilityFlags {
  return Object.freeze(fromWire(ComputerCapabilityFlagsWireSchema, ComputerCapabilityFlagsWireSchema.parse(toWire(ComputerCapabilityFlagsWireSchema, value))) as ComputerCapabilityFlags);
}
export function computerControllerIdentityMatches(a: ComputerControllerIdentity, b: ComputerControllerIdentity): boolean {
  return a.tenant === b.tenant && a.sessionId === b.sessionId && a.targetId === b.targetId && a.controllerInstanceId === b.controllerInstanceId && a.controllerEpoch === b.controllerEpoch && a.leaseEpoch === b.leaseEpoch && a.grantId === b.grantId && a.expiresAt === b.expiresAt;
}
