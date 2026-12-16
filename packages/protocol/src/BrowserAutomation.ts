/** Typed control of a fresh visible app-owned page. This is not arbitrary source execution or an OS network sandbox. */
import { z } from "zod";
import { fromWire, toWire } from "./case/Case";
import { HARNESS_PREFIX } from "./wire/Prefixes";
import { automationOrigin } from "./AutomationExecution";

export const BrowserActionKind = { Open: "open", Navigate: "navigate", Snapshot: "snapshot", Click: "click", Type: "type", Screenshot: "screenshot", Close: "close" } as const;
export const BrowserConsentState = { Approved: "approved", Revoked: "revoked", Expired: "expired", Unavailable: "unavailable" } as const;
export const BrowserActionPhase = { Queued: "queued", Claimed: "claimed", CapturePending: "capture_pending", Terminal: "terminal" } as const;
export const BrowserActionOutcome = { Completed: "completed", Refused: "refused", Uncertain: "uncertain" } as const;
export const BrowserPageReleaseKind = { Closed: "closed", CleanupUnconfirmed: "cleanup_unconfirmed" } as const;
export const BrowserReceiptKind = { Opened: "opened", Snapshot: "snapshot", Acted: "acted", Screenshot: "screenshot", Closed: "closed", Refused: "refused", Uncertain: "uncertain" } as const;
export const BrowserRefusalCode = { InvalidRequest: "invalid_request", AuthorityUnavailable: "authority_unavailable", LeaseRevoked: "lease_revoked", Expired: "expired", StalePage: "stale_page", StaleSnapshot: "stale_snapshot", StaleElement: "stale_element", UnsupportedTarget: "unsupported_target", CancelledBeforeDispatch: "cancelled_before_dispatch", NativeUnavailable: "native_unavailable", CaptureUnavailable: "capture_unavailable", Occluded: "occluded", NotStable: "not_stable", NotActionable: "not_actionable", ProfileRefused: "profile_refused" } as const;
export const BrowserUncertainCode = { MutationOutcomeUnknown: "mutation_outcome_unknown", CancelledAfterDispatch: "cancelled_after_dispatch" } as const;
export const BrowserNavigationAuthorityKind = { ApprovedOrigins: "approved_origins", AnyPublic: "any_public", OwnedLocalFixture: "owned_local_fixture" } as const;
/** Which automation engine drives a page: `cdp` is the existing WebView2/CDP path (the default), `in_page` the injected driver script. Set by trusted code, never by the model. */
export const BrowserEngineKind = { Cdp: "cdp", InPage: "in_page" } as const;
/** `fresh` is a throwaway profile per pane (the default); `site` is a per-site persistent agent profile whose key the host derives from the registrable origin host, never the model. */
export const BrowserProfileMode = { Fresh: "fresh", Site: "site" } as const;
export const BROWSER_CONTROLLER_LIMITS = { visiblePages: 8, snapshotNodes: 500, snapshotTextChars: 20_000, nameChars: 2000, typeChars: 4096, captureBytes: 16 * 1024 * 1024, captureWidth: 8192, captureHeight: 8192, capturePixels: 16_777_216, actionDurationMs: 30_000, leaseDurationMs: 600_000 } as const;
export const BROWSER_CONTROLLER_BOOTSTRAP_ENV = "AGENT_HARNESS_BROWSER_CONTROLLER_BOOTSTRAP";
export const BROWSER_CONTROLLER_CAPABILITY_HEADER = "x-agent-harness-browser-controller-capability";
export const BROWSER_CONTROLLER_PRIVATE_ROOT = `${HARNESS_PREFIX}/_native/browser-controller`;
export const BrowserControllerPrivatePath = { Claim: `${BROWSER_CONTROLLER_PRIVATE_ROOT}/claim`, Receipt: `${BROWSER_CONTROLLER_PRIVATE_ROOT}/receipt`, Capture: `${BROWSER_CONTROLLER_PRIVATE_ROOT}/capture`, Release: `${BROWSER_CONTROLLER_PRIVATE_ROOT}/release`, PageRelease: `${BROWSER_CONTROLLER_PRIVATE_ROOT}/page-release` } as const;
export const BrowserControllerPrivateKind = { Install: "browser_controller_install", Revoke: "browser_controller_revoke", Assert: "browser_controller_assert", CloseInputs: "browser_controller_close_inputs", AssertCleanup: "browser_controller_assert_cleanup" } as const;

const id = z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/);
const epoch = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const artifactId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const url = z.string().max(4096).refine(value => { try { const parsed = new URL(value); return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password && parsed.href === value; } catch { return false; } }, "canonical HTTP(S) URL required");
export interface BrowserControllerIdentity { readonly tenant: string; readonly sessionId: string; readonly paneId: string; readonly instanceId: string; readonly controllerInstanceId: string; readonly controllerEpoch: number; readonly leaseEpoch: number; readonly grantId: string; readonly expiresAt: number }
export const BrowserControllerIdentityWireSchema = z.strictObject({ tenant: id, session_id: id, pane_id: id, instance_id: id, controller_instance_id: id, controller_epoch: epoch, lease_epoch: epoch, grant_id: id, expires_at: epoch });
/** `any_public`: any public http(s) origin (never loopback, private, IP or non-http schemes), the authority of a tool call the person approved or bypassed; `approved_origins` is a person's exact list. */
export type BrowserNavigationAuthority = { readonly kind: "approved_origins"; readonly origins: readonly string[] } | { readonly kind: "any_public" } | { readonly kind: "owned_local_fixture"; readonly fixtureGrantId: string; readonly listenerIdentity: string; readonly listenerGeneration: number; readonly origin: string; readonly expiresAt: number };
/** The most origins one consent grant holds. */
export const BROWSER_CONSENT_MAX_ORIGINS = 16;
const origin = z.string().max(2048).refine(value => automationOrigin(value) === value && !value.includes("*"), "canonical public origin required");
const localOrigin = z.string().refine(value => { try { const parsed = new URL(value); return parsed.origin === value && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1" && Number(parsed.port) >= 1024 && Number(parsed.port) <= 65535; } catch { return false; } }, "exact ephemeral loopback origin required");
export const BrowserNavigationAuthorityWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(BrowserNavigationAuthorityKind.ApprovedOrigins), origins: z.array(origin).min(1).max(BROWSER_CONSENT_MAX_ORIGINS).refine(origins => new Set(origins).size === origins.length) }),
  z.strictObject({ kind: z.literal(BrowserNavigationAuthorityKind.AnyPublic) }),
  z.strictObject({ kind: z.literal(BrowserNavigationAuthorityKind.OwnedLocalFixture), fixture_grant_id: id, listener_identity: id, listener_generation: epoch, origin: localOrigin, expires_at: epoch }),
]);
export type BrowserAction =
  | { readonly kind: "open"; readonly url: string; readonly engine?: typeof BrowserEngineKind[keyof typeof BrowserEngineKind]; readonly profile?: typeof BrowserProfileMode[keyof typeof BrowserProfileMode] }
  | { readonly kind: "navigate"; readonly expectedPageEpoch: number; readonly url: string }
  | { readonly kind: "snapshot"; readonly expectedPageEpoch: number; readonly maxNodes: number; readonly maxTextChars: number }
  | { readonly kind: "click"; readonly expectedPageEpoch: number; readonly documentId: string; readonly snapshotId: string; readonly elementRef: string }
  | { readonly kind: "type"; readonly expectedPageEpoch: number; readonly documentId: string; readonly snapshotId: string; readonly elementRef: string; readonly text: string }
  | { readonly kind: "screenshot"; readonly expectedPageEpoch: number; readonly documentId: string }
  | { readonly kind: "close"; readonly expectedPageEpoch: number };
const page = { expected_page_epoch: epoch };
const element = { ...page, document_id: id, snapshot_id: id, element_ref: id };
export const BrowserActionWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(BrowserActionKind.Open), url, engine: z.enum(BrowserEngineKind).optional(), profile: z.enum(BrowserProfileMode).optional() }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Navigate), ...page, url }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Snapshot), ...page, max_nodes: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.snapshotNodes), max_text_chars: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.snapshotTextChars) }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Click), ...element }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Type), ...element, text: z.string().max(BROWSER_CONTROLLER_LIMITS.typeChars).refine(text => text.isWellFormed()) }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Screenshot), ...page, document_id: id }),
  z.strictObject({ kind: z.literal(BrowserActionKind.Close), ...page }),
]);
export interface BrowserControllerRequest { readonly identity: BrowserControllerIdentity; readonly actionId: string; readonly cleanupOperationId: string; readonly deadlineAt: number; readonly authority: { readonly navigation: BrowserNavigationAuthority; readonly screenshots: boolean }; readonly action: BrowserAction }
export const BrowserControllerRequestWireSchema = z.strictObject({ identity: BrowserControllerIdentityWireSchema, action_id: id, cleanup_operation_id: id, deadline_at: epoch, authority: z.strictObject({ navigation: BrowserNavigationAuthorityWireSchema, screenshots: z.boolean() }), action: BrowserActionWireSchema }).superRefine((request, context) => {
  const navigation = request.authority.navigation;
  if (request.deadline_at > request.identity.expires_at || navigation.kind === BrowserNavigationAuthorityKind.OwnedLocalFixture && request.deadline_at > navigation.expires_at) context.addIssue({ code: "custom", message: "action deadline exceeds authority expiry" });
  if ("url" in request.action) {
    let wanted: string;
    try { wanted = new URL(request.action.url).origin; } catch { return; }
    if (!navigationAllows(navigation, wanted)) context.addIssue({ code: "custom", message: "navigation is outside issued authority" });
  }
  if (request.action.kind === BrowserActionKind.Screenshot && !request.authority.screenshots) context.addIssue({ code: "custom", message: "screenshot capture is not authorized" });
});
export interface BrowserSnapshotNode { readonly elementRef: string; readonly role: string; readonly name: string }
export interface BrowserCapture { readonly artifactId: string; readonly sha256: string; readonly bytes: number; readonly width: number; readonly height: number; readonly mediaType: "image/png" }
export const BrowserCaptureWireSchema = z.strictObject({ artifact_id: artifactId, sha256: hash, bytes: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.captureBytes), width: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.captureWidth), height: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.captureHeight), media_type: z.literal("image/png") }).refine(capture => capture.width * capture.height <= BROWSER_CONTROLLER_LIMITS.capturePixels, "capture pixel ceiling exceeded");
type ReceiptIdentity = { readonly identity: BrowserControllerIdentity; readonly actionId: string };
/** Observed ready-document identity, never an instruction to replay an input action. Omitted while loading. */
export interface BrowserCurrentPage { readonly pageEpoch: number; readonly documentId: string }
export type BrowserActionReceipt = ReceiptIdentity & (
  | { readonly kind: "opened"; readonly pageEpoch: number; readonly documentId: string; readonly url: string; readonly title: string }
  | { readonly kind: "snapshot"; readonly pageEpoch: number; readonly documentId: string; readonly snapshotId: string; readonly nodes: readonly BrowserSnapshotNode[]; readonly truncated: boolean }
  | { readonly kind: "acted"; readonly pageEpoch: number; readonly documentId: string }
  | { readonly kind: "screenshot"; readonly pageEpoch: number; readonly documentId: string; readonly capture: BrowserCapture }
  | { readonly kind: "closed" }
  | { readonly kind: "refused"; readonly code: typeof BrowserRefusalCode.StalePage; readonly currentPage?: BrowserCurrentPage }
  | { readonly kind: "refused"; readonly code: Exclude<typeof BrowserRefusalCode[keyof typeof BrowserRefusalCode], typeof BrowserRefusalCode.StalePage>; readonly currentPage?: never }
  | { readonly kind: "uncertain"; readonly code: typeof BrowserUncertainCode[keyof typeof BrowserUncertainCode] }
);
const receipt = { identity: BrowserControllerIdentityWireSchema, action_id: id };
const document = { page_epoch: epoch, document_id: id };
const node = z.strictObject({ element_ref: id, role: z.string().max(64), name: z.string().max(BROWSER_CONTROLLER_LIMITS.nameChars) });
export const BrowserActionReceiptWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Opened), ...document, url, title: z.string().max(2000) }),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Snapshot), ...document, snapshot_id: id, nodes: z.array(node).max(BROWSER_CONTROLLER_LIMITS.snapshotNodes), truncated: z.boolean() }).refine(value => value.nodes.reduce((sum, node) => sum + node.role.length + node.name.length, 0) <= BROWSER_CONTROLLER_LIMITS.snapshotTextChars, "snapshot text ceiling exceeded"),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Acted), ...document }),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Screenshot), ...document, capture: BrowserCaptureWireSchema }),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Closed) }),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Refused), code: z.enum(BrowserRefusalCode), current_page: z.strictObject(document).optional() }).refine(value => value.current_page === undefined || value.code === BrowserRefusalCode.StalePage, "only stale_page may report a fresh ready document"),
  z.strictObject({ ...receipt, kind: z.literal(BrowserReceiptKind.Uncertain), code: z.enum(BrowserUncertainCode) }),
]);
/** Host/native-only issuance, never a catalogue method, model argument, event or ordinary user token. Hex encodes 32 CSPRNG bytes. */
export interface BrowserControllerBootstrap { readonly controllerInstanceId: string; readonly controllerEpoch: number; readonly capability: string }
export const BrowserControllerBootstrapWireSchema = z.strictObject({ controller_instance_id: id, controller_epoch: epoch, capability: z.string().regex(/^[a-f0-9]{64}$/) });
export const BrowserControllerReferenceWireSchema = BrowserControllerBootstrapWireSchema.omit({ capability: true });
export interface BrowserControllerReference { readonly controllerInstanceId: string; readonly controllerEpoch: number }
export const BrowserControllerClaimWireSchema = z.strictObject({ ...BrowserControllerReferenceWireSchema.shape, action_id: id });
export const BrowserControllerCaptureReferenceWireSchema = z.strictObject({ identity: BrowserControllerIdentityWireSchema, action_id: id, artifact_id: artifactId });
export type BrowserCaptureRelease = { readonly kind: "released" | "cleanup_unconfirmed"; readonly identity: BrowserControllerIdentity; readonly actionId: string; readonly artifactId: string };
export interface BrowserFixtureCleanupReference { readonly fixtureGrantId: string; readonly listenerIdentity: string; readonly listenerGeneration: number }
export interface BrowserPageRelease { readonly kind: typeof BrowserPageReleaseKind[keyof typeof BrowserPageReleaseKind]; readonly identity: BrowserControllerIdentity; readonly cleanupOperationId: string; readonly fixture: BrowserFixtureCleanupReference | null }
export const BrowserPageReleaseWireSchema = z.strictObject({ kind: z.enum(BrowserPageReleaseKind), identity: BrowserControllerIdentityWireSchema, cleanup_operation_id: id, fixture: z.strictObject({ fixture_grant_id: id, listener_identity: id, listener_generation: epoch }).nullable() });
/** Trusted private relay port. All durable effects recheck the captured operation before committing. */
export interface BrowserControllerOperation { readonly signal: AbortSignal; assertCurrent(): Promise<void> }
export interface BrowserControllerRelay {
  claim(reference: BrowserControllerReference, actionId: string, operation: BrowserControllerOperation): Promise<BrowserControllerRequest | null>;
  receipt(receipt: BrowserActionReceipt, operation: BrowserControllerOperation): Promise<void>;
  capture(reference: BrowserControllerReference & { readonly actionId: string; readonly artifactId: string }, bytes: ReadableStream<Uint8Array>, operation: BrowserControllerOperation): Promise<void>;
  release(receipt: BrowserCaptureRelease, operation: BrowserControllerOperation): Promise<void>;
  pageRelease(receipt: BrowserPageRelease, operation: BrowserControllerOperation): Promise<void>;
}
export interface BrowserController {
  perform(request: BrowserControllerRequest, signal: AbortSignal): Promise<BrowserActionReceipt>;
  /** Only a completed capture receipt grants access; fixed private bytes port, no paths/URLs or EventBus bytes. */
  readCapture(identity: BrowserControllerIdentity, actionId: string, artifactId: string, options: { readonly maxBytes: number; readonly signal: AbortSignal }): Promise<ReadableStream<Uint8Array> | null>;
  releaseCapture(identity: BrowserControllerIdentity, actionId: string, artifactId: string): Promise<BrowserCaptureRelease>;
}
/** The wire schemas own strict parsing; these adapters detach values through the existing casing owner. */
export function browserControllerRequest(value: unknown): BrowserControllerRequest {
  const parsed = BrowserControllerRequestWireSchema.parse(toWire(BrowserControllerRequestWireSchema, value));
  const request = fromWire(BrowserControllerRequestWireSchema, parsed) as BrowserControllerRequest;
  Object.freeze(request.identity); Object.freeze(request.action);
  if (request.authority.navigation.kind === BrowserNavigationAuthorityKind.ApprovedOrigins) Object.freeze(request.authority.navigation.origins);
  Object.freeze(request.authority.navigation); Object.freeze(request.authority); return Object.freeze(request);
}
export function browserActionReceipt(value: unknown): BrowserActionReceipt {
  return fromWire(BrowserActionReceiptWireSchema, BrowserActionReceiptWireSchema.parse(toWire(BrowserActionReceiptWireSchema, value))) as BrowserActionReceipt;
}
/** Whether the authority lets a page be at `origin` (an already canonical origin). `any_public` accepts the public http(s) origin the wire schema accepts. */
export function navigationAllows(navigation: { readonly kind: "approved_origins"; readonly origins: readonly string[] } | { readonly kind: "any_public" } | { readonly kind: "owned_local_fixture"; readonly origin: string }, origin: string): boolean {
  switch (navigation.kind) {
    case BrowserNavigationAuthorityKind.ApprovedOrigins: return navigation.origins.includes(origin);
    case BrowserNavigationAuthorityKind.AnyPublic: return automationOrigin(origin) === origin;
    case BrowserNavigationAuthorityKind.OwnedLocalFixture: return navigation.origin === origin;
  }
}
const MAX_ALLOWED_DOMAINS = 32;
const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** A per-task domain allowlist entry: a lowercase hostname (two or more labels) or `*.` plus one, never an IP address, port, path or scheme. */
function allowedDomain(value: string): boolean {
  const labels = (value.startsWith("*.") ? value.slice(2) : value).split(".");
  return labels.length >= 2 && value.length <= 253 && labels.every(label => domainLabel.test(label)) && !/^\d+$/.test(labels[labels.length - 1]!);
}
export const BrowserAllowedDomainsSchema = z.array(z.string().refine(allowedDomain, "lowercase hostname or *.hostname required")).min(1).max(MAX_ALLOWED_DOMAINS).refine(domains => new Set(domains).size === domains.length, "duplicate domain");
/** Validates a trusted allowlist; absent stays absent (no restriction), an empty or malformed list throws. */
export function browserAllowedDomains(value: unknown): readonly string[] | undefined {
  return value === undefined ? undefined : Object.freeze([...BrowserAllowedDomainsSchema.parse(value)]);
}
/** Whether `origin` (a canonical origin) is inside the allowlist: an exact host or a `*.` wildcard for its subdomains (not the root). An absent list allows every origin. */
export function domainAllows(allowedDomains: readonly string[] | undefined, origin: string): boolean {
  if (allowedDomains === undefined) return true;
  let host: string; try { host = new URL(origin).hostname.toLowerCase(); } catch { return false; }
  return allowedDomains.some(domain => domain.startsWith("*.") ? host.endsWith(domain.slice(1)) : host === domain);
}
/** The caps of a browser access profile (docs/BROWSER_PROFILES.md): the name and description are the host's to check, the pattern caps are `parseBrowserProfilePatterns`'s. */
export const BROWSER_PROFILE_LIMITS = { nameChars: 80, descriptionChars: 300, patterns: 200, patternChars: 253 } as const;
/** Why a profile pattern list is refused. */
export const BrowserProfilePatternProblem = { Empty: "empty", TooLong: "too_long", Malformed: "malformed", TooMany: "too_many" } as const;
export type BrowserProfilePatternProblem = (typeof BrowserProfilePatternProblem)[keyof typeof BrowserProfilePatternProblem];
export type BrowserProfilePatternsResult =
  | { readonly ok: true; readonly patterns: readonly string[] }
  | { readonly ok: false; readonly problem: BrowserProfilePatternProblem; /** The entry at fault as written; empty for `too_many`. */ readonly pattern: string };
/** Cleans a profile's pattern list: each entry trimmed and lowercased, repeats dropped (first kept), then held to the same form as a task allowlist entry (a hostname of two or more labels, or `*.` plus one; never an IP address, port, path, scheme, credentials or a bare `*`). Returns the cleaned list or the first problem. */
export function parseBrowserProfilePatterns(value: readonly string[]): BrowserProfilePatternsResult {
  const cleaned: string[] = [];
  for (const raw of value) {
    const pattern = raw.trim().toLowerCase();
    if (pattern === "") return { ok: false, problem: BrowserProfilePatternProblem.Empty, pattern: raw };
    if (pattern.length > BROWSER_PROFILE_LIMITS.patternChars) return { ok: false, problem: BrowserProfilePatternProblem.TooLong, pattern: raw };
    if (!allowedDomain(pattern)) return { ok: false, problem: BrowserProfilePatternProblem.Malformed, pattern: raw };
    if (!cleaned.includes(pattern)) cleaned.push(pattern);
  }
  if (cleaned.length > BROWSER_PROFILE_LIMITS.patterns) return { ok: false, problem: BrowserProfilePatternProblem.TooMany, pattern: "" };
  return { ok: true, patterns: Object.freeze(cleaned) };
}
/** Whether a host (lowercase, no port) is named by a pattern: an exact host, or `*.x` for its subdomains at any depth, never the root `x`. */
export function browserProfilePatternMatches(pattern: string, host: string): boolean {
  const lowered = host.toLowerCase();
  return pattern.startsWith("*.") ? lowered.endsWith(pattern.slice(1)) : lowered === pattern;
}
/** Whether any pattern names the host. */
export function domainDenied(patterns: readonly string[], host: string): boolean {
  return patterns.some(pattern => browserProfilePatternMatches(pattern, host));
}
/** What a profile says about a host. */
export const BrowserProfileVerdict = { Allowed: "allowed", Denied: "denied", NotInAllowList: "not_in_allow_list" } as const;
export type BrowserProfileVerdict = (typeof BrowserProfileVerdict)[keyof typeof BrowserProfileVerdict];
/** The mode words of a profile, mirrored from `BrowserAccessProfileMode` of core (core depends on this package, not the other way). */
export type BrowserProfileLike = { readonly mode: "allow_list" | "deny_list"; readonly patterns: readonly string[] };
/** An allow list lets only its hosts through, a deny list refuses its hosts and lets the rest through. The always-refused origin rules run before this and are never widened by it. */
export function browserProfileVerdict(profile: BrowserProfileLike, host: string): BrowserProfileVerdict {
  const named = domainDenied(profile.patterns, host);
  if (profile.mode === "allow_list") return named ? BrowserProfileVerdict.Allowed : BrowserProfileVerdict.NotInAllowList;
  return named ? BrowserProfileVerdict.Denied : BrowserProfileVerdict.Allowed;
}
/** One attached access profile as the host resolved it: its identity and revision (for the request hash), its name (for the refusal text) and its list. Host-set, trusted, never a model argument. */
export interface BrowserRestrictionProfile extends BrowserProfileLike { readonly id: string; readonly name: string; readonly revision: string }
/** The profiles in force for one browser action. Deny wins; a miss on any allow list refuses (intersection); an empty allow list refuses everything; no profiles allows. */
export interface BrowserProfileRestriction { readonly profiles: readonly BrowserRestrictionProfile[] }
export const BrowserRestrictionRule = { Deny: "deny", NotInAllowList: "not_in_allow_list" } as const;
export type BrowserRestrictionRule = (typeof BrowserRestrictionRule)[keyof typeof BrowserRestrictionRule];
/** Which profile refuses an origin and why; undefined when the restriction allows it. An unparseable origin is refused. Runs after the always-refused origin rules and never widens them. */
export function browserRestrictionVerdict(restriction: BrowserProfileRestriction | undefined, origin: string): { readonly profileId: string; readonly profileName: string; readonly rule: BrowserRestrictionRule } | undefined {
  if (restriction === undefined || restriction.profiles.length === 0) return undefined;
  let host: string;
  try { host = new URL(origin).hostname.toLowerCase(); } catch { const first = restriction.profiles[0]!; return { profileId: first.id, profileName: first.name, rule: BrowserRestrictionRule.NotInAllowList }; }
  const verdicts = restriction.profiles.map(profile => ({ profile, verdict: browserProfileVerdict(profile, host) }));
  const hit = verdicts.find(entry => entry.verdict === BrowserProfileVerdict.Denied) ?? verdicts.find(entry => entry.verdict === BrowserProfileVerdict.NotInAllowList);
  return hit === undefined ? undefined : { profileId: hit.profile.id, profileName: hit.profile.name, rule: hit.verdict === BrowserProfileVerdict.Denied ? BrowserRestrictionRule.Deny : BrowserRestrictionRule.NotInAllowList };
}
export function browserNavigationAuthority(value: unknown): BrowserNavigationAuthority {
  return fromWire(BrowserNavigationAuthorityWireSchema, BrowserNavigationAuthorityWireSchema.parse(toWire(BrowserNavigationAuthorityWireSchema, value))) as BrowserNavigationAuthority;
}
export function browserControllerReference(value: unknown): BrowserControllerReference {
  return Object.freeze(fromWire(BrowserControllerReferenceWireSchema, BrowserControllerReferenceWireSchema.parse(toWire(BrowserControllerReferenceWireSchema, value))) as BrowserControllerReference);
}
export function browserPageRelease(value: unknown): BrowserPageRelease {
  return fromWire(BrowserPageReleaseWireSchema, BrowserPageReleaseWireSchema.parse(toWire(BrowserPageReleaseWireSchema, value))) as BrowserPageRelease;
}
export function browserControllerIdentityMatches(a: BrowserControllerIdentity, b: BrowserControllerIdentity): boolean {
  return a.tenant === b.tenant && a.sessionId === b.sessionId && a.paneId === b.paneId && a.instanceId === b.instanceId && a.controllerInstanceId === b.controllerInstanceId && a.controllerEpoch === b.controllerEpoch && a.leaseEpoch === b.leaseEpoch && a.grantId === b.grantId && a.expiresAt === b.expiresAt;
}
