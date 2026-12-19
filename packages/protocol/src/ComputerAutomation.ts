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
export const COMPUTER_CONTROLLER_LIMITS = { appsListed: 50, displaysListed: 16, snapshotNodes: 500, snapshotTextChars: 20_000, nameChars: 2000, typeChars: 4096, captureBytes: 16 * 1024 * 1024, captureWidth: 8192, captureHeight: 8192, capturePixels: 16_777_216, actionDurationMs: 30_000, leaseDurationMs: 600_000, typingPaceMs: 15 } as const;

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
});

export interface ComputerDisplay { readonly displayId: number; readonly index: number; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly isPrimary: boolean }
export const ComputerDisplayWireSchema = z.strictObject({ display_id: epoch, index: epoch, x: z.number().int(), y: z.number().int(), width: z.number().int().min(0), height: z.number().int().min(0), is_primary: z.boolean() });
export interface ComputerSnapshotNode { readonly elementRef: string; readonly role: string; readonly name: string; readonly value?: string }
export interface ComputerApp { readonly windowId: string; readonly processId: number; readonly processCreationTime?: number; readonly displayId?: number; readonly title: string; readonly processName: string }
export interface ComputerCapture { readonly artifactId: string; readonly sha256: string; readonly bytes: number; readonly width: number; readonly height: number; readonly mediaType: "image/png" }
export const ComputerCaptureWireSchema = z.strictObject({ artifact_id: artifactId, sha256: hash, bytes: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureBytes), width: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureWidth), height: z.number().int().min(1).max(COMPUTER_CONTROLLER_LIMITS.captureHeight), media_type: z.literal("image/png") }).refine(capture => capture.width * capture.height <= COMPUTER_CONTROLLER_LIMITS.capturePixels, "capture pixel ceiling exceeded");

type ReceiptIdentity = { readonly identity: ComputerControllerIdentity; readonly actionId: string };
export type ComputerActionReceipt = ReceiptIdentity & (
  | { readonly kind: "apps"; readonly apps: readonly ComputerApp[]; readonly displays?: readonly ComputerDisplay[] }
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
const app = z.strictObject({ window_id: id, process_id: epoch, process_creation_time: epoch.optional(), display_id: epoch.optional(), title: z.string().max(COMPUTER_CONTROLLER_LIMITS.nameChars), process_name: z.string().max(256) });
export const ComputerActionReceiptWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...receipt, kind: z.literal(ComputerReceiptKind.Apps), apps: z.array(app).max(COMPUTER_CONTROLLER_LIMITS.appsListed), displays: z.array(ComputerDisplayWireSchema).max(COMPUTER_CONTROLLER_LIMITS.displaysListed).optional() }),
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
/** The caps of a computer access profile (docs/COMPUTER.md): the name and description are the host's to check, the pattern caps are `parseComputerProfilePatterns`'s. */
export const COMPUTER_PROFILE_LIMITS = { nameChars: 80, descriptionChars: 300, patterns: 200, patternChars: 253 } as const;
/** Why a profile pattern list is refused. */
export const ComputerProfilePatternProblem = { Empty: "empty", TooLong: "too_long", Malformed: "malformed", TooMany: "too_many" } as const;
export type ComputerProfilePatternProblem = (typeof ComputerProfilePatternProblem)[keyof typeof ComputerProfilePatternProblem];
export type ComputerProfilePatternsResult =
  | { readonly ok: true; readonly patterns: readonly string[] }
  | { readonly ok: false; readonly problem: ComputerProfilePatternProblem; /** The entry at fault as written; empty for `too_many`. */ readonly pattern: string };
const PROCESS_PREFIX = "process:";
const TITLE_PREFIX = "title:";
/** A window as a profile sees it: the title and the process file name. */
export interface ComputerProfileWindow { readonly title: string; readonly processName: string }
function patternWellFormed(pattern: string): boolean {
  if (pattern.startsWith(PROCESS_PREFIX)) {
    const name = pattern.slice(PROCESS_PREFIX.length);
    return name !== "" && !/[\\/*?]/.test(name) && name === name.trim();
  }
  if (pattern.startsWith(TITLE_PREFIX)) return /[^*]/.test(pattern.slice(TITLE_PREFIX.length));
  return false;
}
/** Cleans a profile's pattern list: each entry trimmed and lowercased, repeats dropped (first kept), then held to the grammar `process:<file name>` (exact, no path, no wildcard) or `title:<text>` (a glob where `*` matches any run, with at least one other character). Returns the cleaned list or the first problem. */
export function parseComputerProfilePatterns(value: readonly string[]): ComputerProfilePatternsResult {
  const cleaned: string[] = [];
  for (const raw of value) {
    const pattern = raw.trim().toLowerCase();
    if (pattern === "") return { ok: false, problem: ComputerProfilePatternProblem.Empty, pattern: raw };
    if (pattern.length > COMPUTER_PROFILE_LIMITS.patternChars) return { ok: false, problem: ComputerProfilePatternProblem.TooLong, pattern: raw };
    if (!patternWellFormed(pattern)) return { ok: false, problem: ComputerProfilePatternProblem.Malformed, pattern: raw };
    if (!cleaned.includes(pattern)) cleaned.push(pattern);
  }
  if (cleaned.length > COMPUTER_PROFILE_LIMITS.patterns) return { ok: false, problem: ComputerProfilePatternProblem.TooMany, pattern: "" };
  return { ok: true, patterns: Object.freeze(cleaned) };
}
function globMatches(glob: string, text: string): boolean {
  const parts = glob.split("*");
  if (parts.length === 1) return glob === text;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (!text.startsWith(first) || text.length < first.length + last.length || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}
/** Whether a pattern names the window: `process:` compares the process file name exactly, `title:` is a glob on the title; both ignore case. A pattern of neither form names nothing. */
export function computerProfilePatternMatches(pattern: string, window: ComputerProfileWindow): boolean {
  const lowered = pattern.toLowerCase();
  if (lowered.startsWith(PROCESS_PREFIX)) return window.processName.toLowerCase() === lowered.slice(PROCESS_PREFIX.length);
  if (lowered.startsWith(TITLE_PREFIX)) return globMatches(lowered.slice(TITLE_PREFIX.length), window.title.toLowerCase());
  return false;
}
/** The mode words of a profile, mirrored from `ComputerAccessProfileMode` of core (core depends on this package, not the other way). */
export type ComputerProfileLike = { readonly mode: "allow_list" | "deny_list"; readonly patterns: readonly string[] };
/** One attached access profile as the host resolved it: its identity and revision, its name (for the refusal text) and its list. Host-set, trusted, never a model argument. */
export interface ComputerRestrictionProfile extends ComputerProfileLike { readonly id: string; readonly name: string; readonly revision: string }
/** The profiles in force for one computer session. Deny wins; a miss on any allow list refuses (intersection); an empty allow list refuses everything; no profiles allows. */
export interface ComputerProfileRestriction { readonly profiles: readonly ComputerRestrictionProfile[] }
export const ComputerRestrictionRule = { Deny: "deny", NotInAllowList: "not_in_allow" } as const;
export type ComputerRestrictionRule = (typeof ComputerRestrictionRule)[keyof typeof ComputerRestrictionRule];
export type ComputerRestrictionVerdict = { readonly allowed: true } | { readonly allowed: false; readonly rule: ComputerRestrictionRule; readonly profileName: string };
/** Whether the restriction lets a window be attached, and if not which profile refuses it and by which rule (never the patterns). */
export function computerRestrictionVerdict(restriction: ComputerProfileRestriction | undefined, window: ComputerProfileWindow): ComputerRestrictionVerdict {
  if (restriction === undefined) return { allowed: true };
  const named = restriction.profiles.map(profile => ({ profile, named: profile.patterns.some(pattern => computerProfilePatternMatches(pattern, window)) }));
  const denied = named.find(entry => entry.profile.mode === "deny_list" && entry.named);
  if (denied !== undefined) return { allowed: false, rule: ComputerRestrictionRule.Deny, profileName: denied.profile.name };
  const missed = named.find(entry => entry.profile.mode === "allow_list" && !entry.named);
  if (missed !== undefined) return { allowed: false, rule: ComputerRestrictionRule.NotInAllowList, profileName: missed.profile.name };
  return { allowed: true };
}
