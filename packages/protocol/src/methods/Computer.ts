import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { COMPUTER_CONTROLLER_LIMITS, ComputerActionPhase, ComputerActionReceiptWireSchema, ComputerConsentState, ComputerControllerRequestWireSchema, ComputerGrantMode, ComputerStatusReason, ComputerTakeoverReport, ComputerTargetPhase, ComputerTargetReason } from "../ComputerAutomation";

/** The routes of the app's computer controller: the one home of the route words (docs/COMPUTER.md). The app drains queued actions through them; there is no native bridge. */
export const COMPUTER_ROUTES = {
  controller: `${HARNESS_PREFIX}/computer/controller`,
  controllerUnbind: `${HARNESS_PREFIX}/computer/controller/unbind`,
  pending: `${HARNESS_PREFIX}/computer/actions/pending`,
  claim: `${HARNESS_PREFIX}/computer/actions/{action_id}/claim`,
  receipt: `${HARNESS_PREFIX}/computer/actions/{action_id}/receipt`,
  grantRevoke: `${HARNESS_PREFIX}/computer/grants/{grant_id}/revoke`,
  resume: `${HARNESS_PREFIX}/computer/targets/{target_id}/resume`,
  takeover: `${HARNESS_PREFIX}/computer/targets/{target_id}/takeover`,
  status: `${HARNESS_PREFIX}/computer/status`,
  consentScreenshots: `${HARNESS_PREFIX}/computer/consent/screenshots`,
  captureUpload: `${HARNESS_PREFIX}/computer/captures/{action_id}`,
} as const;

const id = z.string().min(1).max(256);
const reference = { controller_instance_id: id, controller_epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) };
const empty = z.strictObject({});
/** The PNG of a screenshot action travels as base64 in a JSON body (the REST layer has no binary request type for this method): the ceiling is the base64 length of the byte ceiling. */
const captureBase64Chars = Math.ceil(COMPUTER_CONTROLLER_LIMITS.captureBytes / 3) * 4;
const grant = z.strictObject({ id, session_id: id, revision: z.number().int().positive(), mode: z.enum(ComputerGrantMode), window_id: id, screenshots: z.boolean(), expires_at: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), state: z.enum(ComputerConsentState) });
const target = z.strictObject({ id, phase: z.enum(ComputerTargetPhase), reason: z.enum(ComputerTargetReason).optional() });
const consent = { transport: "rest", hostStatus: "EXISTS", errors: ["automation_resource_not_found", "session_not_found", "session_forbidden", "forbidden_scope", "invalid_input", "version_conflict"] } as const;
const common = { transport: "rest", hostStatus: "EXISTS", scope: Scope.ComputerControl } as const;

export const computer = methodsOf([
  defineMethod({ ...common, method: "computer.controller.bind", rest: { verb: "POST", route: COMPUTER_ROUTES.controller, status: 200 }, host: "bindComputerController", summary: "Bind the app's native computer controller; queued actions are issued to this reference only", params: z.strictObject(reference), result: empty, errors: ["automation_resource_not_found", "version_conflict"], idempotent: true }),
  defineMethod({ ...common, method: "computer.controller.unbind", rest: { verb: "POST", route: COMPUTER_ROUTES.controllerUnbind, status: 200 }, host: "unbindComputerController", summary: "Unbind the native computer controller of this instance; later claims and receipts are refused. An instance that is not the bound one changes nothing", params: z.strictObject({ controller_instance_id: id }), result: empty, errors: ["automation_resource_not_found"], idempotent: true }),
  defineMethod({ ...common, method: "computer.actions.pending", rest: { verb: "GET", route: COMPUTER_ROUTES.pending, status: 200 }, host: "pendingComputerActions", summary: "Reconcile bounded queued computer action IDs of this session for the bound controller; claims and authority stay private", params: z.strictObject({ session_id: id, limit: z.coerce.number().int().min(1).max(50).optional() }), result: z.object({ items: z.array(z.strictObject({ action_id: id, state: z.literal(ComputerActionPhase.Queued) })).max(50) }), errors: ["session_not_found", "automation_resource_not_found", "invalid_input"], idempotent: true }),
  defineMethod({ ...common, method: "computer.actions.claim", rest: { verb: "POST", route: COMPUTER_ROUTES.claim, status: 200 }, host: "claimComputerAction", summary: "Claim one queued computer action for the bound controller; answers the request, or null when it is not claimable", params: z.strictObject({ action_id: id, ...reference }), result: ComputerControllerRequestWireSchema.nullable(), errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: false }),
  defineMethod({ ...common, method: "computer.actions.receipt", rest: { verb: "POST", route: COMPUTER_ROUTES.receipt, status: 200 }, host: "submitComputerReceipt", summary: "Post the receipt of a claimed computer action; one receipt per action, a different one is refused", params: z.strictObject({ action_id: id, receipt: ComputerActionReceiptWireSchema }), result: empty, errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: false }),
  defineMethod({ ...common, method: "computer.takeover.report", rest: { verb: "POST", route: COMPUTER_ROUTES.takeover, status: 200 }, host: "reportComputerTakeover", summary: "The native shell reports that the person took over the input or an elevated window took the focus; the target waits for the person. A stale, foreign or closed target is left unchanged", params: z.strictObject({ target_id: id, reason: z.enum(ComputerTakeoverReport), target_epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional() }), result: target, errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: true }),
  defineMethod({ ...common, method: "computer.captures.upload", rest: { verb: "POST", route: COMPUTER_ROUTES.captureUpload, status: 200 }, host: "uploadComputerCapture", summary: "The bound controller uploads the PNG of a screenshot action it reported; the host verifies the signature, size, dimensions and hash against the receipt before it keeps it", params: z.strictObject({ action_id: id, ...reference, artifact_id: id, data_base64: z.string().min(1).max(captureBase64Chars) }), result: empty, errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: true }),
  defineMethod({ ...consent, method: "computer.consent.screenshots", rest: { verb: "POST", route: COMPUTER_ROUTES.consentScreenshots, status: 200 }, host: "setComputerScreenshotConsent", summary: "The person's consent for screenshot pixels to reach the model; off by default, kept in memory by the host, cleared when the controller unbinds", params: z.strictObject({ enabled: z.boolean() }), result: empty, scope: Scope.ComputerAuthorize, idempotent: true }),
  defineMethod({ ...consent, method: "computer.status", rest: { verb: "GET", route: COMPUTER_ROUTES.status, status: 200 }, host: "computerStatus", summary: "View computer availability: why it is unavailable, and with a session the live grant and the target, without controller identity. With no session it answers the host-wide availability and a null grant and target", params: z.strictObject({ session_id: id.optional() }), result: z.strictObject({ available: z.boolean(), reason: z.enum(ComputerStatusReason).optional(), grant: grant.nullable(), target: target.nullable() }), scope: Scope.ComputerRead, idempotent: true }),
  defineMethod({ ...consent, method: "computer.grants.revoke", rest: { verb: "POST", route: COMPUTER_ROUTES.grantRevoke, status: 200 }, host: "revokeComputerGrant", summary: "A person with session Admin revokes computer consent: open actions stop and the target closes", params: z.strictObject({ grant_id: id, expected_revision: z.number().int().positive() }), result: grant, scope: Scope.ComputerAuthorize, idempotent: true }),
  defineMethod({ ...consent, method: "computer.resume", rest: { verb: "POST", route: COMPUTER_ROUTES.resume, status: 200 }, host: "resumeComputerTarget", summary: "A person gives a waiting window back: the target is ready again without a snapshot, so the next ref is stale", params: z.strictObject({ target_id: id }), result: target, scope: Scope.ComputerAuthorize, idempotent: true }),
]);
