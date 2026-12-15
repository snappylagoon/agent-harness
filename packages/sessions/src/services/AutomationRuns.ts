import { AiCallerKind, AiErrorCode, AutomationTarget, automationOrigin, automationPolicyValid, jsonCopy, newId, type AiCaller, type AutomationExecutionPolicy } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused, SessionForbidden } from "../Errors";
import { nextAutomationRun, type AutomationRun, type AutomationRunEvent } from "../automation/State";
import type { AutomationGrant, AutomationGrantIntent } from "../automation/Records";
import { defaultContentHash } from "./DocumentVersions";
import { getAutomationScript } from "./AutomationScripts";
import { loadSession, sessionAccess, type SessionEnv } from "./Support";

export interface RequestAutomationGrantInput {
  caller: AiCaller; sessionId: string; requestId: string; scriptId: string; revision: number;
  inputs: Readonly<Record<string, unknown>>; target: AutomationTarget;
  policy: AutomationGrantIntent["policy"]; sensitiveTraceRequested: boolean; expiresAt: number;
}
export type AutomationGrantInput = { caller: AiCaller; grantId: string };
export type DecideAutomationGrantInput = AutomationGrantInput & { expectedRevision: number; decision: "approve" | "deny"; allowSensitiveCapture: boolean };
export type RevokeAutomationGrantInput = AutomationGrantInput & { expectedRevision: number };
export type StartAutomationRunInput = { caller: AiCaller; sessionId: string; requestId: string; grantId: string; inputs: Readonly<Record<string, unknown>> };
export type AutomationRunInput = { caller: AiCaller; runId: string };
export type CancelAutomationRunInput = AutomationRunInput & { expectedRevision: number };
export type RetryAutomationRunInput = AutomationRunInput & { requestId: string; grantId: string; inputs: Readonly<Record<string, unknown>> };
export type ListAutomationRunsInput = { caller: AiCaller; sessionId: string; limit?: number; cursor?: string };
export type ListAutomationGrantsInput = { caller: AiCaller; sessionId: string; limit?: number };
export function automationGrantView(grant: AutomationGrant) {
  const { tenant: _tenant, callerId: _caller, ...view } = grant;
  return view;
}
export function automationRunView(run: AutomationRun) {
  const { report, ...state } = "report" in run.state ? run.state : { ...run.state, report: null };
  return { id: run.id, sessionId: run.sessionId, requestId: run.requestId, scriptId: run.snapshot.scriptId, sourceRevision: run.snapshot.revision, sourceSha256: run.snapshot.sourceSha256, grantId: run.snapshot.grantId, target: run.snapshot.target, runtimeBundleSha256: run.snapshot.runtimeBundleSha256, deadlineAt: run.snapshot.deadlineAt, state, retryOf: run.retryOf, report, revision: run.revision, createdAt: run.createdAt, updatedAt: run.updatedAt };
}

function invalid(message: string): never { throw new SessionRefused(AiErrorCode.InvalidInput, message); }
const conflict = (message = "automation revision or request identity changed"): never => { throw new SessionConflict(AiErrorCode.VersionConflict, message); };
const missing = (): never => { throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "automation resource not found"); };
function requestIdentity(value: string): void { if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) invalid("invalid automation request identity"); }
function inputHash(inputs: Readonly<Record<string, unknown>>): string {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) invalid("inputs must be a JSON object");
  let encoded: string;
  try {
    let remaining = 100_000;
    const visit = (value: unknown, depth: number): void => {
      if (--remaining < 0 || depth > 32) invalid("automation inputs are too complex");
      if (value === null || typeof value === "boolean" || typeof value === "string" && value.isWellFormed() || typeof value === "number" && Number.isFinite(value)) return;
      if (!value || typeof value !== "object" || !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) invalid("inputs must contain JSON values only");
      if (Array.isArray(value)) for (const item of value) visit(item, depth + 1);
      else for (const item of Object.values(value)) visit(item, depth + 1);
    };
    visit(inputs, 0);
    encoded = JSON.stringify(inputs);
  } catch { return invalid("inputs must be finite bounded JSON"); }
  if (typeof encoded !== "string" || Buffer.byteLength(encoded) > 1024 * 1024) invalid("automation inputs exceed one MiB");
  return defaultContentHash(JSON.parse(encoded));
}
const now = (env: SessionEnv) => env.clock.now().getTime();
async function uploadAuthority(env: SessionEnv, tenant: string, sessionId: string, policy: AutomationExecutionPolicy): Promise<void> {
  for (const id of policy.uploadFileIds) {
    const file = await env.uow.sessionFiles.get(id);
    if (!file || file.deletedAt !== null || file.sessionId !== sessionId || file.tenant !== tenant) invalid("uploads must be live files of this session");
  }
}
async function grantOwned(env: SessionEnv, input: AutomationGrantInput, action: SessionAction): Promise<AutomationGrant> {
  const grant = await env.uow.automationGrants.get(input.grantId);
  if (!grant) return missing();
  try {
    const session = await loadSession(env, grant.sessionId, input.caller, { action, lock: action !== SessionAction.View });
    if (session.tenant !== grant.tenant) return missing();
  } catch (error) { if (error instanceof SessionNotFound) return missing(); throw error; }
  return grant;
}
export async function requestAutomationGrant(env: SessionEnv, input: RequestAutomationGrantInput): Promise<AutomationGrant> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run, lock: true });
  requestIdentity(input.requestId);
  const script = await getAutomationScript(env, input);
  if (script.sessionId !== session.id) return missing();
  if (!Object.values(AutomationTarget).includes(input.target) || typeof input.sensitiveTraceRequested !== "boolean" || input.policy?.capture?.kind !== "standard" || !automationPolicyValid(input.policy)) invalid("invalid automation target or policy");
  const origins = input.policy.network.origins.map(origin => automationOrigin(origin)!);
  const intent: AutomationGrantIntent = { scriptId: script.id, revision: script.revision, sourceSha256: script.sourceSha256, inputsHash: inputHash(input.inputs), target: input.target, policy: jsonCopy({ ...input.policy, network: { kind: "public_origins", origins } }), sensitiveTraceRequested: input.sensitiveTraceRequested, expiresAt: input.expiresAt };
  const intentHash = defaultContentHash({ ...intent });
  const prior = await env.uow.automationGrants.byRequest(session.tenant, session.id, input.caller.id, input.requestId);
  if (prior) return prior.intentHash === intentHash ? prior : conflict();
  if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now(env) || input.expiresAt > now(env) + 600_000) invalid("grant expiry must be within ten minutes");
  await uploadAuthority(env, session.tenant, session.id, input.policy);
  const grant: AutomationGrant = { id: newId(), tenant: session.tenant, sessionId: session.id, callerId: input.caller.id, requestId: input.requestId, intentHash, intent, state: { kind: "pending" }, revision: 1, createdAt: now(env) };
  const stored = await env.uow.automationGrants.add(grant);
  return stored.intentHash === intentHash ? stored : conflict();
}
export async function getAutomationGrant(env: SessionEnv, input: AutomationGrantInput): Promise<AutomationGrant> { return grantOwned(env, input, SessionAction.View); }
export async function listAutomationGrants(env: SessionEnv, input: { caller: AiCaller; sessionId: string; limit?: number }): Promise<{ items: AutomationGrant[] }> {
  await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) invalid("invalid automation page limit");
  return { items: await env.uow.automationGrants.list(input.sessionId, Math.min(200, Math.max(1, input.limit ?? 50))) };
}
export async function decideAutomationGrant(env: SessionEnv, input: DecideAutomationGrantInput): Promise<AutomationGrant> {
  const grant = await grantOwned(env, input, SessionAction.Admin);
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.AutomationAuthorizationRequired, "a person must decide automation authority");
  if (grant.revision !== input.expectedRevision || grant.state.kind !== "pending") return conflict();
  if (grant.intent.expiresAt <= now(env)) invalid("automation grant expired");
  if (input.decision !== "approve" && input.decision !== "deny") invalid("invalid decision");
  if (input.decision === "approve" && grant.intent.sensitiveTraceRequested && input.allowSensitiveCapture !== true) invalid("sensitive trace requires explicit authorization");
  const policy: AutomationExecutionPolicy = jsonCopy({ ...grant.intent.policy, capture: grant.intent.sensitiveTraceRequested ? { ...grant.intent.policy.capture, kind: "sensitive_trace", authorizationId: grant.id } : grant.intent.policy.capture });
  const next: AutomationGrant = { ...grant, revision: grant.revision + 1, state: input.decision === "approve" ? { kind: "approved", approvedBy: input.caller.id, decidedAt: now(env), policy } : { kind: "denied", decidedBy: input.caller.id, decidedAt: now(env) } };
  if (!(await env.uow.automationGrants.replace(next, grant.revision))) return conflict();
  return next;
}
export async function revokeAutomationGrant(env: SessionEnv, input: RevokeAutomationGrantInput): Promise<AutomationGrant> {
  const grant = await grantOwned(env, input, SessionAction.Admin);
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.AutomationAuthorizationRequired, "a person must revoke automation authority");
  if (grant.state.kind === "revoked") return grant;
  if (grant.revision !== input.expectedRevision) return conflict();
  const next: AutomationGrant = { ...grant, revision: grant.revision + 1, state: { kind: "revoked", revokedBy: input.caller.id, revokedAt: now(env) } };
  if (!(await env.uow.automationGrants.replace(next, grant.revision))) return conflict();
  const run = await env.uow.automationRuns.byGrant(grant.id);
  if (run) await applyAutomationRunEvent(env, run.id, { kind: "stop", reason: "grant_revoked" });
  return next;
}
export async function startAutomationRun(env: SessionEnv, input: StartAutomationRunInput, trusted: { runtimeBundleSha256: string | null; retryOf?: string }): Promise<AutomationRun> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run, lock: true });
  requestIdentity(input.requestId);
  const inputsHash = inputHash(input.inputs);
  const requestHash = defaultContentHash({ grantId: input.grantId, inputsHash, retryOf: trusted.retryOf ?? null });
  const prior = await env.uow.automationRuns.byRequest(session.tenant, session.id, input.caller.id, input.requestId);
  if (prior) return prior.requestHash === requestHash ? prior : conflict();
  const grant = await grantOwned(env, input, SessionAction.Run);
  if (grant.sessionId !== session.id || grant.callerId !== input.caller.id || grant.state.kind !== "approved" || grant.intent.expiresAt <= now(env) || grant.intent.inputsHash !== inputsHash) invalid("no matching live approved automation grant");
  if (trusted.runtimeBundleSha256 !== null && !/^[a-f0-9]{64}$/.test(trusted.runtimeBundleSha256)) invalid("invalid trusted runtime bundle digest");
  await uploadAuthority(env, session.tenant, session.id, grant.state.policy);
  const script = await getAutomationScript(env, { caller: input.caller, scriptId: grant.intent.scriptId, revision: grant.intent.revision });
  if (script.sourceSha256 !== grant.intent.sourceSha256) invalid("source no longer matches grant");
  const snapshot = { scriptId: script.id, revision: script.revision, source: script.source, sourceSha256: script.sourceSha256, inputs: structuredClone(input.inputs), grantId: grant.id, grantHash: defaultContentHash({ intent: grant.intent, policy: grant.state.policy }), target: grant.intent.target, runtimeBundleSha256: trusted.runtimeBundleSha256, deadlineAt: Math.min(grant.intent.expiresAt, now(env) + grant.state.policy.limits.durationMs), policy: jsonCopy(grant.state.policy) };
  const run: AutomationRun = { id: newId(), tenant: session.tenant, sessionId: session.id, callerId: input.caller.id, caller: jsonCopy(input.caller), requestId: input.requestId, requestHash, snapshot, state: trusted.runtimeBundleSha256 === null ? { phase: "terminal", outcome: "rejected", reason: "runtime_unavailable", finishedAt: now(env), report: null } : { phase: "queued" }, retryOf: trusted.retryOf ?? null, revision: 1, attemptSerial: 0, createdAt: now(env), updatedAt: now(env) };
  const stored = await env.uow.automationRuns.add(run);
  return stored.requestId === input.requestId && stored.callerId === input.caller.id && stored.requestHash === requestHash ? stored : conflict("a grant authorizes only one execution; retry requires a new approval");
}
export async function getAutomationRun(env: SessionEnv, input: AutomationRunInput, action: SessionAction = SessionAction.View): Promise<AutomationRun> {
  const run = await env.uow.automationRuns.get(input.runId);
  if (!run) return missing();
  try {
    const session = await loadSession(env, run.sessionId, input.caller, { action });
    return session.tenant === run.tenant ? run : missing();
  } catch (error) { if (error instanceof SessionNotFound) return missing(); throw error; }
}
export async function listAutomationRuns(env: SessionEnv, input: { caller: AiCaller; sessionId: string; limit?: number; cursor?: string }): Promise<{ items: AutomationRun[]; nextCursor: string | null }> {
  await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  if (!Number.isSafeInteger(limit)) invalid("invalid automation page limit");
  const rows = await env.uow.automationRuns.list(input.sessionId, limit + 1, input.cursor);
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
}
export async function cancelAutomationRun(env: SessionEnv, input: CancelAutomationRunInput): Promise<AutomationRun> {
  const run = await getAutomationRun(env, input, SessionAction.Run);
  if (run.state.phase === "terminal" || run.state.phase === "stopping" || run.state.phase === "finalizing") return run;
  if (run.revision !== input.expectedRevision) return conflict();
  return applyAutomationRunEvent(env, run.id, { kind: "stop", reason: "cancelled" }, input.expectedRevision);
}
export async function retryAutomationRun(env: SessionEnv, input: RetryAutomationRunInput, trusted: { runtimeBundleSha256: string | null }): Promise<AutomationRun> {
  const prior = await getAutomationRun(env, input, SessionAction.Run);
  if (prior.state.phase !== "terminal") return conflict("retry requires a terminal run with confirmed execution cleanup");
  const grant = await grantOwned(env, input, SessionAction.Run);
  if (grant.id === prior.snapshot.grantId || grant.intent.scriptId !== prior.snapshot.scriptId || grant.intent.revision !== prior.snapshot.revision || grant.intent.sourceSha256 !== prior.snapshot.sourceSha256 || grant.intent.target !== prior.snapshot.target || grant.intent.inputsHash !== inputHash(prior.snapshot.inputs)) invalid("retry requires new explicit authority for the original pinned work");
  return startAutomationRun(env, { caller: input.caller, sessionId: prior.sessionId, requestId: input.requestId, grantId: grant.id, inputs: input.inputs }, { ...trusted, retryOf: prior.id });
}
/** Trusted effect port only: deliberately absent from client protocol and IHost. Caller owns commit. */
export async function applyAutomationRunEvent(env: SessionEnv, runId: string, event: AutomationRunEvent, expectedRevision?: number): Promise<AutomationRun> {
  const run = await env.uow.automationRuns.get(runId);
  if (!run) return missing();
  if (expectedRevision !== undefined && run.revision !== expectedRevision) return conflict();
  const next = nextAutomationRun(run, event, now(env));
  if (next !== run && !(await env.uow.automationRuns.replace(next, run.revision))) return conflict();
  return next;
}

/** Live checks for trusted effects and upload reads, in addition to the immutable authority snapshot. */
export async function automationRunAuthorized(env: SessionEnv, run: AutomationRun): Promise<boolean> {
  const session = await env.uow.sessions.get(run.sessionId);
  const grant = await env.uow.automationGrants.get(run.snapshot.grantId);
  if (!session || session.tenant !== run.tenant || !(await sessionAccess(env, run.caller, session, SessionAction.View)) || !(await sessionAccess(env, run.caller, session, SessionAction.Run)) || !grant || grant.tenant !== run.tenant || grant.sessionId !== run.sessionId || grant.state.kind !== "approved" || grant.intent.expiresAt <= now(env)) return false;
  if (defaultContentHash({ intent: grant.intent, policy: grant.state.policy }) !== run.snapshot.grantHash) return false;
  try { await uploadAuthority(env, session.tenant, session.id, run.snapshot.policy); } catch { return false; }
  return true;
}
