import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { AUTOMATION_CEILINGS, AutomationArtifactKind, AutomationTarget } from "../AutomationExecution";
import { FileView } from "../wire/Views";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { verbatim } from "../wire/Verbatim";

const id = z.string().min(1).max(256);
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const inputs = verbatim(z.record(z.string(), z.unknown()), "Opaque bounded JSON inputs retain exact application keys; the service validates depth, size and finite JSON values");
const revision = z.number().int().min(1);
const epoch = z.number().int().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const captureFields = { screenshots: z.boolean(), downloads: z.boolean(), logs: z.boolean() };
const standardCapture = z.strictObject({ kind: z.literal("standard"), ...captureFields });
const capture = z.discriminatedUnion("kind", [standardCapture, z.strictObject({ kind: z.literal("sensitive_trace"), ...captureFields, authorization_id: id })]);
const limits = z.strictObject(Object.fromEntries(Object.entries(AUTOMATION_CEILINGS).map(([key, max]) => [key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`), z.number().int().min(1).max(max)])) as Record<string, z.ZodNumber>);
const basePolicy = { network: z.strictObject({ kind: z.literal("public_origins"), origins: z.array(z.string().max(2048)).max(32) }), upload_file_ids: z.array(id).max(20), limits };
const requestedPolicy = z.strictObject({ ...basePolicy, capture: standardCapture });
const policy = z.strictObject({ ...basePolicy, capture });
const intent = z.strictObject({ script_id: id, revision, source_sha256: hash, inputs_hash: hash, target: z.enum(AutomationTarget), policy: requestedPolicy, sensitive_trace_requested: z.boolean(), expires_at: epoch });
const grantState = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("pending") }), z.strictObject({ kind: z.literal("approved"), policy, approved_by: id, decided_at: epoch }), z.strictObject({ kind: z.literal("denied"), decided_by: id, decided_at: epoch }), z.strictObject({ kind: z.literal("revoked"), revoked_by: id, revoked_at: epoch })]);
export const AutomationGrantView = z.strictObject({ id, session_id: id, request_id: requestId, intent_hash: hash, intent, state: grantState, revision, created_at: epoch });
const attempt = z.strictObject({ run_id: id, session_id: id, attempt_id: id, lease_epoch: revision, worker_id: id, lease_until: epoch });
const outcome = z.enum(["succeeded", "failed", "cancelled", "timed_out", "lost", "rejected"]);
const state = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("queued") }),
  z.strictObject({ phase: z.literal("starting"), attempt }), z.strictObject({ phase: z.literal("running"), attempt }),
  z.strictObject({ phase: z.literal("stopping"), attempt, reason: z.enum(["cancelled", "timed_out", "grant_revoked", "executor_lost"]) }),
  z.strictObject({ phase: z.literal("finalizing"), attempt, outcome, reason: z.string(), exited_at: epoch }),
  z.strictObject({ phase: z.literal("terminal"), outcome, reason: z.string(), finished_at: epoch }),
]);
export const AutomationRunView = z.strictObject({ id, session_id: id, request_id: requestId, script_id: id, source_revision: revision, source_sha256: hash, grant_id: id, target: z.enum(AutomationTarget), runtime_bundle_sha256: hash.nullable(), deadline_at: epoch, state, retry_of: id.nullable(), report: z.strictObject({ assertions: z.array(z.strictObject({ title: z.string().max(2000), outcome: z.enum(["passed", "failed"]), duration_ms: z.number().nonnegative() })).max(AUTOMATION_CEILINGS.assertionCount) }).nullable(), revision, created_at: epoch, updated_at: epoch });
const root = `${HARNESS_PREFIX}/automation`;
export const AutomationArtifactView = z.strictObject({ id, session_id: id, run_id: id, attempt_id: id, lease_epoch: revision, kind: z.enum(AutomationArtifactKind), name: z.string().max(200), media_type: z.string().max(127), bytes: epoch, sha256: hash, sensitive: z.boolean(), created_at: epoch });
const errors = ["session_not_found", "session_forbidden", "automation_resource_not_found", "automation_authorization_required", "automation_script_not_found", "invalid_input", "version_conflict"] as const;
const common = { transport: "rest", hostStatus: "EXISTS", errors } as const;
export const automationRuns = methodsOf([
  defineMethod({ ...common, method: "automation.runs.retry", rest: { verb: "POST", route: `${root}/runs/{run_id}/retry`, status: 201 }, summary: "Explicitly request a new run for terminal pinned work using a fresh approval; never replays automatically", params: z.strictObject({ run_id: id, request_id: requestId, grant_id: id, inputs }), result: AutomationRunView, scope: Scope.AutomationRun, host: "retryAutomationRun", idempotent: true }),
  defineMethod({ ...common, method: "automation.artifacts.get", rest: { verb: "GET", route: `${root}/artifacts/{artifact_id}`, status: 200 }, summary: "Read one visible artifact manifest with its sensitive capture authority checks", params: z.strictObject({ artifact_id: id }), result: AutomationArtifactView, scope: Scope.AutomationRead, host: "getAutomationArtifact", idempotent: true }),
  defineMethod({ ...common, method: "automation.artifacts.list", rest: { verb: "GET", route: `${root}/runs/{run_id}/artifacts`, status: 200 }, summary: "List visible run artifact manifests without exposing blob keys", params: z.strictObject({ run_id: id }), result: z.object({ items: z.array(AutomationArtifactView) }), scope: Scope.AutomationRead, host: "listAutomationArtifacts", idempotent: true }),
  defineMethod({ ...common, method: "automation.artifacts.read", rest: { verb: "GET", route: `${root}/artifacts/{artifact_id}/content`, status: 200, response: "binary" }, summary: "Download verified bytes as an inert attachment; sensitive traces require additional trace scope", params: z.strictObject({ artifact_id: id }), result: z.string().meta({ format: "binary" }), errors: [...errors, "files_not_configured"], scope: Scope.AutomationRead, host: "readAutomationArtifact", idempotent: true }),
  defineMethod({ ...common, method: "automation.artifacts.promote", rest: { verb: "POST", route: `${root}/artifacts/{artifact_id}/attachment`, status: 201 }, summary: "Explicitly promote one nonsensitive artifact under the session attachment policy", params: z.strictObject({ artifact_id: id }), result: FileView, errors: [...errors, "files_not_configured", "file_unsupported", "file_too_large", "file_limit_reached"], scope: Scope.FilesWrite, host: "promoteAutomationArtifact", idempotent: false }),
  defineMethod({ ...common, method: "automation.grants.request", rest: { verb: "POST", route: `${root}/grants`, status: 201 }, summary: "Request one bounded execution approval for exact source, inputs and target", params: z.strictObject({ session_id: id, request_id: requestId, script_id: id, revision, inputs, target: z.enum(AutomationTarget), policy: requestedPolicy, sensitive_trace_requested: z.boolean(), expires_at: epoch }), result: AutomationGrantView, scope: Scope.AutomationRun, host: "requestAutomationGrant", idempotent: true }),
  defineMethod({ ...common, method: "automation.grants.get", rest: { verb: "GET", route: `${root}/grants/{grant_id}`, status: 200 }, summary: "Read a visible session execution approval", params: z.strictObject({ grant_id: id }), result: AutomationGrantView, scope: Scope.AutomationRead, host: "getAutomationGrant", idempotent: true }),
  defineMethod({ ...common, method: "automation.grants.list", rest: { verb: "GET", route: `${root}/grants`, status: 200 }, summary: "List visible session execution approvals", params: z.strictObject({ session_id: id, limit: limitParam(1, 200) }), result: z.object({ items: z.array(AutomationGrantView) }), scope: Scope.AutomationRead, host: "listAutomationGrants", idempotent: true }),
  defineMethod({ ...common, method: "automation.grants.decide", rest: { verb: "POST", route: `${root}/grants/{grant_id}/decision`, status: 200 }, summary: "A person administers exact execution authority, with separate sensitive capture consent", params: z.strictObject({ grant_id: id, expected_revision: revision, decision: z.enum(["approve", "deny"]), allow_sensitive_capture: z.boolean() }), result: AutomationGrantView, scope: Scope.AutomationAuthorize, host: "decideAutomationGrant", idempotent: false }),
  defineMethod({ ...common, method: "automation.grants.revoke", rest: { verb: "POST", route: `${root}/grants/{grant_id}/revoke`, status: 200 }, summary: "Revoke authority and request cancellation; live work remains stopping until exit", params: z.strictObject({ grant_id: id, expected_revision: revision }), result: AutomationGrantView, scope: Scope.AutomationAuthorize, host: "revokeAutomationGrant", idempotent: true }),
  defineMethod({ ...common, method: "automation.runs.start", rest: { verb: "POST", route: `${root}/runs`, status: 201 }, summary: "Persist an explicitly approved execution request; unavailable runtimes return a rejected run", params: z.strictObject({ session_id: id, request_id: requestId, grant_id: id, inputs }), result: AutomationRunView, scope: Scope.AutomationRun, host: "startAutomationRun", idempotent: true }),
  defineMethod({ ...common, method: "automation.runs.get", rest: { verb: "GET", route: `${root}/runs/{run_id}`, status: 200 }, summary: "Read durable execution status without source or inputs", params: z.strictObject({ run_id: id }), result: AutomationRunView, scope: Scope.AutomationRead, host: "getAutomationRun", idempotent: true }),
  defineMethod({ ...common, method: "automation.runs.list", rest: { verb: "GET", route: `${root}/runs`, status: 200 }, summary: "List durable session execution status", params: z.strictObject({ session_id: id, limit: limitParam(1, 200), cursor: cursorParam }), result: page(AutomationRunView), scope: Scope.AutomationRead, host: "listAutomationRuns", idempotent: true }),
  defineMethod({ ...common, method: "automation.runs.cancel", rest: { verb: "POST", route: `${root}/runs/{run_id}/cancel`, status: 200 }, summary: "Request cancellation of the exact current run revision", params: z.strictObject({ run_id: id, expected_revision: revision }), result: AutomationRunView, scope: Scope.AutomationRun, host: "cancelAutomationRun", idempotent: true }),
]);
