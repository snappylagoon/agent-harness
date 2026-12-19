import { AiCallerKind, AiErrorCode, newId, ComputerActionKind, ComputerConsentState, ComputerGrantMode, ComputerReceiptKind, ComputerRefusalCode, ComputerStatusReason, ComputerTargetReason, ComputerUncertainCode, COMPUTER_CONTROLLER_LIMITS, computerActionReceipt, computerControllerIdentityMatches, computerControllerRequest, type AiCaller, type ComputerAction, type ComputerActionReceipt, type ComputerControllerIdentity, type ComputerWindowIdentity } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused, SessionConflict, SessionForbidden } from "../Errors";
import { ComputerActionPhase, ComputerTargetPhase, computerCaptureId, computerLeaseExpiresAt, nextComputerAction, nextComputerCapture, nextComputerTarget, observedComputerTarget, type ComputerActionRecord, type ComputerAutomationRecord, type ComputerCaptureEvent, type ComputerGrant, type ComputerTarget, type ComputerTargetState } from "../computer/State";
import { defaultContentHash } from "./DocumentVersions";
import { loadSession, type SessionEnv } from "./Support";

/** Which native controller is connected now. `null`: none, so nothing can be claimed or granted. */
export interface ComputerServiceAuthority {
  readonly tenant: string;
  readonly controller: Pick<ComputerControllerIdentity, "controllerInstanceId" | "controllerEpoch"> | null;
}
type Scope = ComputerServiceAuthority;
const missing = (): never => { throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "computer resource unavailable"); };
const invalid = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };
const refuse = (code: typeof ComputerRefusalCode[keyof typeof ComputerRefusalCode], message: string): never => invalid(`rule: ${code}: ${message}`);
const conflict = (): never => { throw new SessionConflict(AiErrorCode.VersionConflict, "computer authority or action changed"); };
const at = (env: SessionEnv) => env.clock.now().getTime();
const sameWindow = (a: ComputerWindowIdentity, b: ComputerWindowIdentity) => a.windowId === b.windowId && a.processId === b.processId && a.processCreationTime === b.processCreationTime;
function requestId(value: string) { if (typeof value !== "string" || value.length < 1 || value.length > 200 || !value.isWellFormed() || value.includes("\0")) invalid("invalid computer request identity"); }
function windowIdentity(value: ComputerWindowIdentity): ComputerWindowIdentity {
  if (typeof value?.windowId !== "string" || value.windowId.length < 1 || !Number.isSafeInteger(value.processId) || value.processId < 1 || !Number.isSafeInteger(value.processCreationTime) || value.processCreationTime < 1) invalid("invalid computer window identity");
  return { windowId: value.windowId, processId: value.processId, processCreationTime: value.processCreationTime };
}
/** A grant is live for this scope: approved, not expired, and captured by the controller that is connected now. */
function live(grant: ComputerGrant, scope: Scope, now: number): boolean {
  return grant.tenant === scope.tenant && grant.state.phase === "approved" && grant.expiresAt > now && grant.controller !== undefined && grant.controller.controllerInstanceId === scope.controller?.controllerInstanceId && grant.controller.controllerEpoch === scope.controller.controllerEpoch;
}
async function session(env: SessionEnv, caller: AiCaller, sessionId: string, scope: Scope, action: SessionAction) {
  const found = await loadSession(env, sessionId, caller, { action, lock: action !== SessionAction.View });
  if (found.tenant !== scope.tenant) return missing();
  return found;
}
async function owned(env: SessionEnv, caller: AiCaller, id: string, scope: Scope, action: SessionAction) {
  const record = await env.uow.computerAutomation.get(id);
  if (!record || record.tenant !== scope.tenant) return missing();
  try { await session(env, caller, record.sessionId, scope, action); }
  catch (error) { if (error instanceof SessionNotFound) return missing(); throw error; }
  return record;
}
async function save<T extends ComputerAutomationRecord>(env: SessionEnv, record: T): Promise<T> {
  const next = { ...record, revision: record.revision + 1, updatedAt: at(env) };
  if (!(await env.uow.computerAutomation.replace(next, record.revision))) return conflict();
  return next;
}
function base(env: SessionEnv, caller: AiCaller, sessionId: string, request: string, scope: Scope) { return { id: newId(), tenant: scope.tenant, sessionId, callerId: caller.id, requestId: request, revision: 1, createdAt: at(env), updatedAt: at(env) }; }
/** One granted window per desktop: refused `busy` while any live grant of the tenant exists (any session), except the one named. */
async function refuseWhileBusy(env: SessionEnv, scope: Scope, except?: string): Promise<void> {
  const grants = await env.uow.computerAutomation.approvedGrants(scope.tenant, 50);
  if (grants.some(grant => grant.id !== except && live(grant, scope, at(env)))) refuse(ComputerRefusalCode.Busy, "another window is already granted on this desktop; revoke or wait for that grant to end");
}
function captured(scope: Scope): NonNullable<Scope["controller"]> { return scope.controller === null ? refuse(ComputerRefusalCode.NativeUnavailable, "the app's native computer controller is not connected; restart the app") : { controllerInstanceId: scope.controller.controllerInstanceId, controllerEpoch: scope.controller.controllerEpoch }; }

/** A person grants one window and a mode before tools can use it; model input cannot mint or broaden this record. Screenshots to the model stay off unless the person asks. */
export async function authorizeComputer(env: SessionEnv, input: { caller: AiCaller; sessionId: string; requestId: string; window: ComputerWindowIdentity; mode: typeof ComputerGrantMode[keyof typeof ComputerGrantMode]; screenshots?: boolean }, scope: Scope): Promise<ComputerGrant> {
  await session(env, input.caller, input.sessionId, scope, SessionAction.Admin);
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must grant visible computer authority");
  requestId(input.requestId);
  const window = windowIdentity(input.window), screenshots = input.screenshots ?? false;
  if (typeof screenshots !== "boolean" || !Object.values(ComputerGrantMode).includes(input.mode)) invalid("invalid computer grant");
  const controller = captured(scope);
  const prior = await env.uow.computerAutomation.byRequest("grant", scope.tenant, input.sessionId, input.caller.id, input.requestId);
  if (prior) return prior.kind === "grant" && defaultContentHash({ window, mode: input.mode, screenshots }) === defaultContentHash({ window: prior.window, mode: prior.mode, screenshots: prior.screenshots }) ? prior : conflict();
  await refuseWhileBusy(env, scope);
  if ((await env.uow.computerAutomation.list("grant", input.sessionId, 21)).length >= 20) invalid("computer grant count ceiling reached");
  const grant: ComputerGrant = { ...base(env, input.caller, input.sessionId, input.requestId, scope), kind: "grant", mode: input.mode, window, screenshots, controller, expiresAt: computerLeaseExpiresAt(at(env)), state: { phase: "approved" } };
  const stored = await env.uow.computerAutomation.add(grant);
  return stored.kind === "grant" ? stored : conflict();
}
export async function getComputerRecord(env: SessionEnv, input: { caller: AiCaller; id: string }, scope: Scope) { return owned(env, input.caller, input.id, scope, SessionAction.View); }
/** The queued, unexpired actions of one session that are bound to the controller connected now: ids only, the app drains them by claim. */
export async function pendingComputerActions(env: SessionEnv, input: { caller: AiCaller; sessionId: string; limit?: number }, scope: Scope) {
  await session(env, input.caller, input.sessionId, scope, SessionAction.View);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) invalid("computer reconciliation limit must be within fifty");
  const records = await env.uow.computerAutomation.list("action", input.sessionId, 200);
  return records.filter(record => record.kind === "action" && record.state.phase === ComputerActionPhase.Queued && record.request.deadlineAt > at(env) && record.request.identity.controllerInstanceId === scope.controller?.controllerInstanceId && record.request.identity.controllerEpoch === scope.controller.controllerEpoch).slice(0, limit).map(record => ({ actionId: record.id, state: ComputerActionPhase.Queued }));
}
/** Public consent view. It never exposes the process identity or the controller. Expiry and availability are derived. */
export function computerGrantView(grant: ComputerGrant, scope: Scope, now: number) {
  const state = grant.state.phase === "revoked" ? ComputerConsentState.Revoked : grant.expiresAt <= now ? ComputerConsentState.Expired : live(grant, scope, now) ? ComputerConsentState.Approved : ComputerConsentState.Unavailable;
  return { id: grant.id, sessionId: grant.sessionId, revision: grant.revision, mode: grant.mode, windowId: grant.window.windowId, screenshots: grant.screenshots, expiresAt: grant.expiresAt, state };
}
export async function computerActionAuthorized(env: SessionEnv, action: ComputerActionRecord, scope: Scope): Promise<boolean> {
  try { await session(env, action.caller, action.sessionId, scope, SessionAction.Run); }
  catch (error) { if (error instanceof SessionNotFound || error instanceof SessionForbidden) return false; throw error; }
  if (action.targetId === null) return true;
  const grant = await env.uow.computerAutomation.get(action.request.identity.grantId);
  return grant?.kind === "grant" && live(grant, scope, at(env));
}
const DRIVE_ACTIONS: readonly string[] = [ComputerActionKind.Click, ComputerActionKind.Type, ComputerActionKind.Key];
/** ready goes through the reducer; any other phase that may still take close or snapshot becomes busy keeping what was last seen. */
function busyState(state: ComputerTargetState, actionId: string): ComputerTargetState {
  if (state.phase === ComputerTargetPhase.Ready) return nextComputerTarget(state, { kind: "action_prepared", actionId });
  const observed = observedComputerTarget(state);
  return { phase: ComputerTargetPhase.Busy, actionId, prior: state.phase === ComputerTargetPhase.AwaitingPerson ? state.prior : observed === null ? null : { target: observed, snapshot: null } };
}
/**
 * Admits one action. `implicitConsent === true` (set only by the host port inside prepare, never a caller or model argument) mints the session's
 * one grant on an attach; anything else needs a grant the person made. `apps` needs neither a grant nor a target: it is bound to the captured controller and is journaled like any action (its `targetId` is null).
 */
export async function prepareComputerAction(env: SessionEnv, input: { caller: AiCaller; sessionId: string; requestId: string; targetId?: string; action: ComputerAction; /** The tool call itself was approved by the person or by the session's permission mode. */ implicitConsent?: boolean; /** Trusted, host-resolved identity of the window an `attach` names; required to mint an implicit grant. */ window?: ComputerWindowIdentity; /** The person's consent for pixels to reach the model, read by the host when it mints the implicit grant. Set only by the host port; a caller field is dropped. */ screenshots?: boolean }, scope: Scope): Promise<ComputerActionRecord> {
  await session(env, input.caller, input.sessionId, scope, SessionAction.Run);
  requestId(input.requestId);
  const hostWindow = input.window === undefined ? undefined : windowIdentity(input.window);
  const requestHash = defaultContentHash({ targetId: input.targetId ?? null, action: input.action, window: hostWindow ?? null });
  const prior = await env.uow.computerAutomation.byRequest("action", scope.tenant, input.sessionId, input.caller.id, input.requestId);
  if (prior) return prior.kind === "action" && prior.requestHash === requestHash ? prior : conflict();
  if ((await env.uow.computerAutomation.list("action", input.sessionId, 200)).length >= 200) invalid("computer action count ceiling reached");
  const controller = captured(scope);
  const action = input.action;
  if (action.kind === ComputerActionKind.Apps) {
    // apps lists windows before any grant exists: no target, no grant, only the bound controller. Its ids are the action id (a sentinel the controller echoes back).
    const appsId = newId();
    const expiresAt = computerLeaseExpiresAt(at(env));
    const request = computerControllerRequest({ identity: { tenant: scope.tenant, sessionId: input.sessionId, targetId: appsId, controllerInstanceId: controller.controllerInstanceId, controllerEpoch: controller.controllerEpoch, leaseEpoch: 1, grantId: appsId, expiresAt }, actionId: appsId, deadlineAt: Math.min(at(env) + COMPUTER_CONTROLLER_LIMITS.actionDurationMs, expiresAt), authority: { mode: ComputerGrantMode.Observe, screenshots: false, window: { windowId: appsId, processId: 1, processCreationTime: 1 } }, action });
    const appsRecord: ComputerActionRecord = { ...base(env, input.caller, input.sessionId, input.requestId, scope), id: appsId, kind: "action", caller: { ...input.caller }, targetId: null, requestHash, request, state: { phase: ComputerActionPhase.Queued } };
    const stored = await env.uow.computerAutomation.add(appsRecord);
    return stored.kind === "action" && stored.id === appsRecord.id ? stored : conflict();
  }
  let target: ComputerTarget, grant: ComputerGrant;
  const actionId = newId();
  if (action.kind === ComputerActionKind.Attach) {
    if (input.targetId !== undefined) invalid("attach creates a fresh target");
    const grants = (await env.uow.computerAutomation.approvedGrants(scope.tenant, 50)).filter(record => live(record, scope, at(env)));
    const own = grants.find(record => record.sessionId === input.sessionId && record.window.windowId === action.windowId);
    if (grants.some(record => record !== own)) refuse(ComputerRefusalCode.Busy, "another window is already granted on this desktop; revoke or wait for that grant to end");
    let matched: ComputerGrant | undefined = own;
    if (matched !== undefined && action.mode === ComputerGrantMode.Drive && matched.mode === ComputerGrantMode.Observe && input.implicitConsent === true && hostWindow !== undefined && hostWindow.windowId === action.windowId) {
      // The person approved a drive-mode attach for this window: end the observe grant and any open target of it so a drive grant can be minted.
      await save(env, { ...matched, state: { phase: "revoked" } });
      const priorTargets = await env.uow.computerAutomation.list("target", input.sessionId, 200);
      for (const candidate of priorTargets) {
        if (candidate.kind === "target" && candidate.identity.grantId === matched.id && candidate.state.phase !== ComputerTargetPhase.Closed) {
          await save(env, { ...candidate, state: nextComputerTarget(candidate.state, { kind: "closed", reason: "upgraded" }) });
        }
      }
      matched = undefined;
    }
    if (matched === undefined && input.implicitConsent === true) {
      if (hostWindow === undefined || hostWindow.windowId !== action.windowId) return invalid("rule: the window to grant is not resolved");
      if ((await env.uow.computerAutomation.list("grant", input.sessionId, 21)).length >= 20) invalid("rule: this session already holds 20 computer grants; start a new session");
      const minted: ComputerGrant = { ...base(env, input.caller, input.sessionId, `implicit:${input.requestId}`, scope), kind: "grant", mode: action.mode, window: hostWindow, screenshots: input.screenshots === true, controller, expiresAt: computerLeaseExpiresAt(at(env)), state: { phase: "approved" } };
      const stored = await env.uow.computerAutomation.add(minted);
      if (stored.kind !== "grant") return conflict();
      matched = stored;
    }
    if (!matched) throw new SessionForbidden(AiErrorCode.ForbiddenScope, `rule: no consent grant for window ${action.windowId}. Approve it in the computer consent list`);
    if (action.mode === ComputerGrantMode.Drive && matched.mode === ComputerGrantMode.Observe) refuse(ComputerRefusalCode.ModeObserveOnly, "the grant is observe only");
    grant = matched;
    const targets = await env.uow.computerAutomation.list("target", input.sessionId, 200);
    if (targets.some(record => record.kind === "target" && record.identity.grantId === grant.id && record.state.phase !== ComputerTargetPhase.Closed)) return conflict();
    target = { ...base(env, input.caller, input.sessionId, input.requestId, scope), kind: "target", identity: { tenant: scope.tenant, sessionId: input.sessionId, targetId: "", controllerInstanceId: controller.controllerInstanceId, controllerEpoch: controller.controllerEpoch, leaseEpoch: 1, grantId: grant.id, expiresAt: grant.expiresAt }, state: { phase: ComputerTargetPhase.Busy, actionId, prior: null } };
    target = { ...target, identity: { ...target.identity, targetId: target.id } };
    const stored = await env.uow.computerAutomation.add(target);
    if (stored.kind !== "target" || stored.id !== target.id) return conflict();
  } else {
    const record = input.targetId === undefined ? null : await owned(env, input.caller, input.targetId, scope, SessionAction.Run);
    if (record?.kind !== "target" || record.sessionId !== input.sessionId) return missing();
    target = record;
    const found = await env.uow.computerAutomation.get(target.identity.grantId);
    if (found?.kind !== "grant" || !live(found, scope, at(env)) || target.identity.controllerInstanceId !== controller.controllerInstanceId || target.identity.controllerEpoch !== controller.controllerEpoch) return missing();
    grant = found;
    if (grant.mode === ComputerGrantMode.Observe && DRIVE_ACTIONS.includes(action.kind)) refuse(ComputerRefusalCode.ModeObserveOnly, "the grant is observe only");
    const state = target.state;
    if (state.phase === ComputerTargetPhase.Busy || state.phase === ComputerTargetPhase.Closed) return conflict();
    if (state.phase === ComputerTargetPhase.AwaitingPerson && action.kind !== ComputerActionKind.Close) refuse(state.reason === ComputerTargetReason.ElevatedWindow ? ComputerRefusalCode.ElevatedWindow : ComputerRefusalCode.AwaitingPerson, "the window is waiting for the person; only close is accepted until they resume it");
    if (state.phase === ComputerTargetPhase.Uncertain && action.kind !== ComputerActionKind.Snapshot && action.kind !== ComputerActionKind.Close) return conflict();
    const observed = observedComputerTarget(state);
    if (observed === null ? action.kind !== ComputerActionKind.Snapshot : action.expectedTargetEpoch !== observed.targetEpoch) return conflict();
    if (action.kind === ComputerActionKind.Click || action.kind === ComputerActionKind.Type) {
      const snapshot = state.phase === ComputerTargetPhase.Ready ? state.observation.snapshot : null;
      if (!snapshot || snapshot.snapshotId !== action.snapshotId || !snapshot.nodes.some(node => node.elementRef === action.elementRef)) return conflict();
    }
    target = await save(env, { ...target, state: busyState(state, actionId) });
  }
  const request = computerControllerRequest({ identity: target.identity, actionId, deadlineAt: Math.min(at(env) + COMPUTER_CONTROLLER_LIMITS.actionDurationMs, grant.expiresAt), authority: { mode: grant.mode, screenshots: grant.screenshots, window: grant.window }, action });
  const record: ComputerActionRecord = { ...base(env, input.caller, input.sessionId, input.requestId, scope), id: actionId, kind: "action", caller: { ...input.caller }, targetId: target.id, requestHash, request, state: { phase: ComputerActionPhase.Queued } };
  const stored = await env.uow.computerAutomation.add(record);
  return stored.kind === "action" && stored.id === record.id ? stored : conflict();
}
/** Private native claim: consumes queued once. A reconnect never turns claimed back into queued. */
export async function claimComputerAction(env: SessionEnv, actionId: string, reference: Pick<ComputerControllerIdentity, "controllerInstanceId" | "controllerEpoch">, scope: Scope) {
  const action = await env.uow.computerAutomation.get(actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== ComputerActionPhase.Queued || action.request.deadlineAt <= at(env) || action.request.identity.controllerInstanceId !== reference.controllerInstanceId || action.request.identity.controllerEpoch !== reference.controllerEpoch || reference.controllerInstanceId !== scope.controller?.controllerInstanceId || reference.controllerEpoch !== scope.controller.controllerEpoch) return null;
  if (!(await computerActionAuthorized(env, action, scope))) return null;
  if (action.targetId !== null) {
    const target = action.targetId === null ? null : await env.uow.computerAutomation.get(action.targetId);
    if (target?.kind !== "target" || target.state.phase !== ComputerTargetPhase.Busy || target.state.actionId !== action.id) return null;
  }
  await save(env, { ...action, state: nextComputerAction(action.state, { kind: "claim" }) });
  return action.request;
}
function accepts(action: ComputerActionRecord, receipt: ComputerActionReceipt): boolean {
  if (receipt.kind === ComputerReceiptKind.Refused || receipt.kind === ComputerReceiptKind.Uncertain) return true;
  switch (action.request.action.kind) {
    case ComputerActionKind.Apps: return receipt.kind === ComputerReceiptKind.Apps;
    case ComputerActionKind.Attach: return receipt.kind === ComputerReceiptKind.Attached;
    case ComputerActionKind.Snapshot: return receipt.kind === ComputerReceiptKind.Snapshot;
    case ComputerActionKind.Click: case ComputerActionKind.Type: case ComputerActionKind.Key: return receipt.kind === ComputerReceiptKind.Acted;
    case ComputerActionKind.Screenshot: return receipt.kind === ComputerReceiptKind.Screenshot;
    case ComputerActionKind.Close: return receipt.kind === ComputerReceiptKind.Closed;
  }
}
/** What a terminal receipt does to a busy target. A refusal returns the target to what was last seen; one that never saw a window closes it. */
function targetAfter(state: Extract<ComputerTargetState, { phase: "busy" }>, receipt: ComputerActionReceipt): ComputerTargetState {
  switch (receipt.kind) {
    case ComputerReceiptKind.Closed: return nextComputerTarget(state, { kind: "closed", reason: "closed" });
    case ComputerReceiptKind.Uncertain: return nextComputerTarget(state, { kind: "fault_after_dispatch" });
    case ComputerReceiptKind.Refused:
      if (state.prior === null) return { phase: ComputerTargetPhase.Closed, reason: receipt.code };
      switch (receipt.code) {
        case ComputerRefusalCode.LeaseRevoked: case ComputerRefusalCode.AuthorityUnavailable: return { phase: ComputerTargetPhase.Closed, reason: receipt.code };
        case ComputerRefusalCode.ElevatedWindow: return nextComputerTarget(state, { kind: "elevated_window_focused" });
        case ComputerRefusalCode.AwaitingPerson: return nextComputerTarget(state, { kind: "takeover_detected" });
        default: return { phase: ComputerTargetPhase.Ready, observation: { ...state.prior, snapshot: receipt.code === ComputerRefusalCode.StaleElement || receipt.code === ComputerRefusalCode.StaleSnapshot ? null : state.prior.snapshot } };
      }
    default: return nextComputerTarget(state, { kind: "receipt_ok", receipt });
  }
}
/** A stale, duplicate, foreign or mismatching receipt is inert: it returns null and changes nothing. */
export async function acceptComputerReceipt(env: SessionEnv, value: ComputerActionReceipt, scope: Scope): Promise<ComputerActionRecord | null> {
  const receipt = computerActionReceipt(value);
  const action = await env.uow.computerAutomation.get(receipt.actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== ComputerActionPhase.Claimed || !computerControllerIdentityMatches(action.request.identity, receipt.identity) || !accepts(action, receipt) || receipt.identity.controllerInstanceId !== scope.controller?.controllerInstanceId || receipt.identity.controllerEpoch !== scope.controller.controllerEpoch) return null;
  if (action.request.deadlineAt <= at(env)) return stopAction(env, action, "expired");
  if (!(await computerActionAuthorized(env, action, scope))) return null;
  if (action.targetId === null) {
    // no target or grant to move: the receipt settles the action alone
    return save(env, { ...action, state: nextComputerAction(action.state, { kind: "receipt", receipt }) });
  }
  const target = action.targetId === null ? null : await env.uow.computerAutomation.get(action.targetId);
  const grant = await env.uow.computerAutomation.get(receipt.identity.grantId);
  if (target?.kind !== "target" || target.state.phase !== ComputerTargetPhase.Busy || target.state.actionId !== action.id || grant?.kind !== "grant" || !live(grant, scope, at(env))) return null;
  if (receipt.kind === ComputerReceiptKind.Attached && !sameWindow(receipt.window, grant.window)) return null;
  if ("targetEpoch" in receipt && action.request.action.kind !== ComputerActionKind.Attach && "expectedTargetEpoch" in action.request.action && receipt.targetEpoch < action.request.action.expectedTargetEpoch) return null;
  const saved = await save(env, { ...action, state: nextComputerAction(action.state, { kind: "receipt", receipt }) });
  if (saved.state.phase === ComputerActionPhase.CapturePending) {
    await env.uow.computerAutomation.add({ kind: "capture", id: computerCaptureId(action.id), tenant: action.tenant, sessionId: action.sessionId, callerId: action.callerId, requestId: action.id, targetId: action.targetId, actionId: action.id, identity: { ...action.request.identity }, candidate: { ...saved.state.receipt.capture }, nativeRelease: "pending", state: { phase: "awaiting_bytes" }, revision: 1, createdAt: at(env), updatedAt: at(env) });
    return saved;
  }
  await save(env, { ...target, state: targetAfter(target.state, receipt) });
  if (receipt.kind === ComputerReceiptKind.Closed && grant.state.phase !== "revoked") {
    await save(env, { ...grant, state: { phase: "revoked" } });
  }
  return saved;
}
/** The one capture transition the journal needs now: apply an event, record the native buffer release, and commit the screenshot action once the PNG is ready and released. The pixel flow itself is a later slice. */
export async function advanceComputerCapture(env: SessionEnv, input: { captureId: string; event?: ComputerCaptureEvent; nativeRelease?: "released" | "cleanup_unconfirmed" }, scope: Scope) {
  const capture = await env.uow.computerAutomation.get(input.captureId);
  if (capture?.kind !== "capture" || capture.tenant !== scope.tenant) return null;
  const state = input.event === undefined ? capture.state : nextComputerCapture(capture.state, input.event);
  const nativeRelease = capture.nativeRelease === "pending" ? input.nativeRelease ?? capture.nativeRelease : capture.nativeRelease;
  const next = state === capture.state && nativeRelease === capture.nativeRelease ? capture : await save(env, { ...capture, state, nativeRelease });
  if (next.state.phase !== "ready" || next.nativeRelease !== "released") return next;
  const action = await env.uow.computerAutomation.get(next.actionId);
  // a cancellation or revocation is never undone by a late release acknowledgement
  if (action?.kind !== "action" || action.state.phase !== ComputerActionPhase.CapturePending || action.request.deadlineAt <= at(env) || !(await computerActionAuthorized(env, action, scope))) return next;
  const target = action.targetId === null ? null : await env.uow.computerAutomation.get(action.targetId);
  if (target?.kind !== "target" || target.state.phase !== ComputerTargetPhase.Busy || target.state.actionId !== action.id) return next;
  await save(env, { ...action, state: nextComputerAction(action.state, { kind: "capture_committed" }) });
  await save(env, { ...target, state: nextComputerTarget(target.state, { kind: "receipt_ok", receipt: action.state.receipt }) });
  return next;
}
/** Authorized stop settles honestly: a claimed mutation cannot be reported as never dispatched. */
async function stopAction(env: SessionEnv, action: ComputerActionRecord, reason: "cancelled" | "expired" | "revoked"): Promise<ComputerActionRecord> {
  if (action.state.phase === ComputerActionPhase.Terminal) return action;
  const receipt: ComputerActionReceipt = action.state.phase === ComputerActionPhase.Queued
    ? { kind: ComputerReceiptKind.Refused, identity: action.request.identity, actionId: action.id, code: reason === "expired" ? ComputerRefusalCode.Expired : reason === "revoked" ? ComputerRefusalCode.LeaseRevoked : ComputerRefusalCode.CancelledBeforeDispatch }
    : { kind: ComputerReceiptKind.Uncertain, identity: action.request.identity, actionId: action.id, code: ComputerUncertainCode.CancelledAfterDispatch };
  const saved = await save(env, { ...action, state: { phase: ComputerActionPhase.Terminal, receipt } });
  const target = action.targetId === null ? null : await env.uow.computerAutomation.get(action.targetId);
  if (target?.kind === "target" && target.state.phase === ComputerTargetPhase.Busy && target.state.actionId === action.id) {
    const state: ComputerTargetState = reason === "revoked" ? { phase: ComputerTargetPhase.Closed, reason }
      : receipt.kind === ComputerReceiptKind.Uncertain ? nextComputerTarget(target.state, { kind: "fault_after_dispatch" })
      : target.state.prior ? { phase: ComputerTargetPhase.Ready, observation: target.state.prior } : { phase: ComputerTargetPhase.Closed, reason };
    await save(env, { ...target, state });
  }
  return saved;
}
export async function cancelComputerAction(env: SessionEnv, input: { caller: AiCaller; actionId: string }, scope: Scope) {
  const record = await owned(env, input.caller, input.actionId, scope, SessionAction.Run);
  if (record.kind !== "action") return missing();
  return stopAction(env, record, "cancelled");
}
/** The person revokes: queued and claimed actions stop and the target closes. An agent caller is refused. */
export async function revokeComputerGrant(env: SessionEnv, input: { caller: AiCaller; grantId: string; expectedRevision: number }, scope: Scope): Promise<ComputerGrant> {
  const record = await owned(env, input.caller, input.grantId, scope, SessionAction.Admin);
  if (record.kind !== "grant") return missing();
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must revoke visible computer authority");
  if (record.state.phase === "revoked") return record;
  if (record.revision !== input.expectedRevision) return conflict();
  const grant = await save(env, { ...record, state: { phase: "revoked" } });
  for (const candidate of await env.uow.computerAutomation.list("action", record.sessionId, 200)) {
    if (candidate.kind === "action" && candidate.request.identity.grantId === grant.id && candidate.state.phase !== ComputerActionPhase.Terminal) await stopAction(env, candidate, "revoked");
  }
  for (const candidate of await env.uow.computerAutomation.list("target", record.sessionId, 200)) {
    if (candidate.kind === "target" && candidate.identity.grantId === grant.id && candidate.state.phase !== ComputerTargetPhase.Closed) await save(env, { ...candidate, state: nextComputerTarget(candidate.state, { kind: "closed", reason: "revoked" }) });
  }
  return grant;
}
/** The person gave the window back: it becomes ready without a snapshot, so the next action must snapshot first. A target not waiting is returned unchanged. */
export async function resumeComputerTarget(env: SessionEnv, input: { caller: AiCaller; targetId: string }, scope: Scope): Promise<ComputerTarget> {
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must resume a window that waits for them");
  const record = await owned(env, input.caller, input.targetId, scope, SessionAction.Run);
  if (record.kind !== "target") return missing();
  const state = nextComputerTarget(record.state, { kind: "person_resumed" });
  return state === record.state ? record : save(env, { ...record, state });
}
/**
 * What the native shell saw: the person took over the input, or an elevated window took the focus. Trusted controller path like claim and receipt:
 * only the controller connected now, and only the one the target is bound to, may report. A report for a foreign, stale (older epoch), closed or already
 * waiting target is inert and returns the record unchanged. The target waits for the person (`awaiting_person`) until they resume or close it.
 */
export async function reportComputerTakeover(env: SessionEnv, input: { caller: AiCaller; targetId: string; reason: typeof ComputerTargetReason.UserTakeover | typeof ComputerTargetReason.ElevatedWindow; targetEpoch?: number }, scope: Scope): Promise<ComputerTarget> {
  if (input.reason !== ComputerTargetReason.UserTakeover && input.reason !== ComputerTargetReason.ElevatedWindow) invalid("invalid computer takeover reason");
  const record = await owned(env, input.caller, input.targetId, scope, SessionAction.Run);
  if (record.kind !== "target") return missing();
  const own = scope.controller !== null && record.identity.controllerInstanceId === scope.controller.controllerInstanceId && record.identity.controllerEpoch === scope.controller.controllerEpoch;
  if (!own) return record;
  const grant = await env.uow.computerAutomation.get(record.identity.grantId);
  if (grant?.kind !== "grant" || !live(grant, scope, at(env))) return record;
  const kind = input.reason === ComputerTargetReason.UserTakeover ? "takeover_detected" as const : "elevated_window_focused" as const;
  const state = nextComputerTarget(record.state, input.targetEpoch === undefined ? { kind } : { kind, targetEpoch: input.targetEpoch });
  return state === record.state ? record : save(env, { ...record, state });
}
/** Public view of a target: its id and phase, and why it waits when it waits. No identity, no controller, no snapshot. */
export function computerTargetView(target: ComputerTarget) {
  return { id: target.id, phase: target.state.phase, ...(target.state.phase === ComputerTargetPhase.AwaitingPerson ? { reason: target.state.reason } : {}) };
}
/** The settings view of computer use for one session. `unavailable` is what the host facts say (os, elevated host, no controller); the grant and the target are read, never stored flags. */
export async function computerStatus(env: SessionEnv, input: { caller: AiCaller; sessionId?: string; unavailable?: typeof ComputerStatusReason[keyof typeof ComputerStatusReason] }, scope: Scope) {
  const { sessionId } = input;
  // no session: the host-wide answer (availability only), for a page that has no chat
  if (sessionId === undefined) return { available: input.unavailable === undefined, ...(input.unavailable === undefined ? {} : { reason: input.unavailable }), grant: null, target: null };
  await session(env, input.caller, sessionId, scope, SessionAction.View);
  const now = at(env);
  const grants = (await env.uow.computerAutomation.list("grant", sessionId, 200)).filter((record): record is ComputerGrant => record.kind === "grant").map(grant => ({ grant, view: computerGrantView(grant, scope, now) }));
  const shown = grants.find(row => row.view.state === ComputerConsentState.Approved) ?? null;
  const target = shown === null ? null : (await env.uow.computerAutomation.list("target", sessionId, 200)).find((record): record is ComputerTarget => record.kind === "target" && record.identity.grantId === shown.grant.id && record.state.phase !== ComputerTargetPhase.Closed) ?? null;
  return {
    available: input.unavailable === undefined,
    ...(input.unavailable === undefined ? {} : { reason: input.unavailable }),
    grant: shown === null ? null : shown.view,
    target: target === null ? null : computerTargetView(target),
  };
}
/** Trusted reconciliation only: an expired grant, a lost controller or a past deadline stops the action. */
export async function reconcileComputerActions(env: SessionEnv, sessionId: string, scope: Scope): Promise<void> {
  for (const record of await env.uow.computerAutomation.list("action", sessionId, 200)) {
    if (record.kind !== "action" || record.tenant !== scope.tenant || record.state.phase === ComputerActionPhase.Terminal) continue;
    const grant = record.targetId === null ? null : await env.uow.computerAutomation.get(record.request.identity.grantId);
    if ((record.targetId !== null && grant?.kind !== "grant") || !(await computerActionAuthorized(env, record, scope)) || scope.controller?.controllerInstanceId !== record.request.identity.controllerInstanceId || scope.controller.controllerEpoch !== record.request.identity.controllerEpoch) await stopAction(env, record, "revoked");
    else if (record.request.deadlineAt <= at(env)) await stopAction(env, record, "expired");
  }
}
