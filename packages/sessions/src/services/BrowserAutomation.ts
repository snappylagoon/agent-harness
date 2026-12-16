import { AiCallerKind, AiErrorCode, newId, BrowserConsentState, type AiCaller } from "@agent-harness/core";
import { navigationAllows, domainAllows, browserAllowedDomains, browserNavigationAuthority, browserControllerReference, browserPageRelease, BrowserRefusalCode, BrowserUncertainCode, BROWSER_CONTROLLER_LIMITS, browserControllerRequest, browserActionReceipt, browserControllerIdentityMatches, browserRestrictionVerdict, BrowserRestrictionRule } from "@agent-harness/core";
import type { BrowserProfileRestriction, BrowserAction, BrowserActionReceipt, BrowserControllerReference, BrowserNavigationAuthority, BrowserPageRelease } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused, SessionConflict, SessionForbidden } from "../Errors";
import { browserCaptureId, nextBrowserAction, nextBrowserPage, observedBrowserPage, detectLoginWall, type BrowserGrant, type BrowserPage, type BrowserActionRecord, type BrowserAutomationRecord, type BrowserReadyPage } from "../browser/State";
import { defaultContentHash } from "./DocumentVersions";
import { loadSession, type SessionEnv } from "./Support";

export interface BrowserServiceAuthority {
  readonly tenant: string;
  readonly controller: BrowserControllerReference | null;
  readonly cleanupController?: BrowserControllerReference | null;
  /** Host-owned retained listener/session lease check; never a model callback or supplied destination. */
  fixtureLive(authority: Extract<BrowserNavigationAuthority, { kind: "owned_local_fixture" }>, sessionId: string): boolean;
}
const missing = (): never => { throw new SessionNotFound(AiErrorCode.BrowserResourceNotFound, "browser resource unavailable"); };
const invalid = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };
const conflict = (): never => { throw new SessionConflict(AiErrorCode.VersionConflict, "browser authority or action changed"); };
const at = (env: SessionEnv) => env.clock.now().getTime();
function requestId(value: string) { if (typeof value !== "string" || value.length < 1 || value.length > 200 || !value.isWellFormed() || value.includes("\0")) invalid("invalid browser request identity"); }
function live(grant: BrowserGrant, scope: BrowserServiceAuthority, now: number): boolean {
  return grant.tenant === scope.tenant && grant.state.phase === "approved" && grant.expiresAt > now && (grant.navigation.kind !== "owned_local_fixture" ? grant.controller !== undefined && grant.controller.controllerInstanceId === scope.controller?.controllerInstanceId && grant.controller.controllerEpoch === scope.controller.controllerEpoch : grant.navigation.expiresAt > now && scope.fixtureLive(grant.navigation, grant.sessionId));
}
async function session(env: SessionEnv, caller: AiCaller, sessionId: string, scope: BrowserServiceAuthority, action: SessionAction) {
  const found = await loadSession(env, sessionId, caller, { action, lock: action !== SessionAction.View });
  if (found.tenant !== scope.tenant) return missing();
  return found;
}
async function owned(env: SessionEnv, caller: AiCaller, id: string, scope: BrowserServiceAuthority, action: SessionAction) {
  const record = await env.uow.browserAutomation.get(id);
  if (!record || record.tenant !== scope.tenant) return missing();
  try { await session(env, caller, record.sessionId, scope, action); }
  catch (error) { if (error instanceof SessionNotFound) return missing(); throw error; }
  return record;
}
async function save<T extends BrowserAutomationRecord>(env: SessionEnv, record: T): Promise<T> {
  const next = { ...record, revision: record.revision + 1, updatedAt: at(env) };
  if (!(await env.uow.browserAutomation.replace(next, record.revision))) return conflict();
  return next;
}
/** A person grants one session authority before tools can use it; model input cannot mint or broaden this record. */
export async function authorizeBrowser(env: SessionEnv, input: { caller: AiCaller; sessionId: string; requestId: string; navigation: BrowserNavigationAuthority; screenshots: boolean; expiresAt: number; allowedDomains?: readonly string[] }, scope: BrowserServiceAuthority): Promise<BrowserGrant> {
  input = { ...input, navigation: browserNavigationAuthority(input.navigation) };
  const controller = scope.controller === null ? null : browserControllerReference(scope.controller);
  await session(env, input.caller, input.sessionId, scope, SessionAction.Admin);
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must grant visible browser authority");
  requestId(input.requestId);
  const navigation = browserNavigationAuthority(input.navigation);
  const allowedDomains = browserAllowedDomains(input.allowedDomains);
  if (navigation.kind === "approved_origins" && controller === null) invalid("native browser controller unavailable");
  const prior = await env.uow.browserAutomation.byRequest("grant", scope.tenant, input.sessionId, input.caller.id, input.requestId);
  if (prior) return prior.kind === "grant" && defaultContentHash({ navigation, screenshots: input.screenshots, expiresAt: input.expiresAt, allowedDomains: allowedDomains ?? null }) === defaultContentHash({ navigation: prior.navigation, screenshots: prior.screenshots, expiresAt: prior.expiresAt, allowedDomains: prior.allowedDomains ?? null }) ? prior : conflict();
  if (typeof input.screenshots !== "boolean" || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= at(env) || input.expiresAt > at(env) + BROWSER_CONTROLLER_LIMITS.leaseDurationMs) invalid("browser grant must expire within ten minutes");
  if (navigation.kind === "owned_local_fixture" && (input.expiresAt > navigation.expiresAt || !scope.fixtureLive(navigation, input.sessionId))) invalid("owned browser fixture lease unavailable");
  if ((await env.uow.browserAutomation.list("grant", input.sessionId, 21)).length >= 20) invalid("browser grant count ceiling reached");
  const grant: BrowserGrant = { kind: "grant", id: newId(), tenant: scope.tenant, sessionId: input.sessionId, callerId: input.caller.id, requestId: input.requestId, revision: 1, createdAt: at(env), updatedAt: at(env), navigation, ...(controller === null ? {} : { controller }), screenshots: input.screenshots, ...(allowedDomains === undefined ? {} : { allowedDomains }), expiresAt: input.expiresAt, state: { phase: "approved" } };
  const stored = await env.uow.browserAutomation.add(grant);
  if (stored.kind !== "grant") return conflict();
  return stored;
}
export async function getBrowserRecord(env: SessionEnv, input: { caller: AiCaller; id: string }, scope: BrowserServiceAuthority) { return owned(env, input.caller, input.id, scope, SessionAction.View); }
/** Public consent views never expose fixture, native identity or capability. Expiry/availability are derived. */
export function browserConsentView(grant: BrowserGrant, scope: BrowserServiceAuthority, now: number) {
  if (grant.navigation.kind !== "approved_origins") return missing();
  return { id: grant.id, sessionId: grant.sessionId, revision: grant.revision, origins: [...grant.navigation.origins], screenshots: grant.screenshots, expiresAt: grant.expiresAt, state: grant.state.phase === "revoked" ? BrowserConsentState.Revoked : grant.expiresAt <= now ? BrowserConsentState.Expired : live(grant, scope, now) ? BrowserConsentState.Approved : BrowserConsentState.Unavailable };
}
export async function listBrowserGrants(env: SessionEnv, input: { caller: AiCaller; sessionId: string }, scope: BrowserServiceAuthority) {
  await session(env, input.caller, input.sessionId, scope, SessionAction.View);
  const records = await env.uow.browserAutomation.list("grant", input.sessionId, 20);
  return { available: scope.controller !== null, items: records.filter((row): row is BrowserGrant => row.kind === "grant" && row.tenant === scope.tenant && row.navigation.kind === "approved_origins").map(row => browserConsentView(row, scope, at(env))) };
}
export async function browserFixtureSession(env: SessionEnv, input: { caller: AiCaller; sessionId: string }, scope: BrowserServiceAuthority) {
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must own the browser fixture");
  const found = await session(env, input.caller, input.sessionId, scope, SessionAction.Admin);
  if (found.createdAt === null) return invalid("fixture session creation identity unavailable");
  return { ...found, createdAt: found.createdAt };
}
export async function browserActionAuthorized(env: SessionEnv, action: BrowserActionRecord, scope: BrowserServiceAuthority): Promise<boolean> {
  try { await session(env, action.caller, action.sessionId, scope, SessionAction.Run); }
  catch (error) { if (error instanceof SessionNotFound || error instanceof SessionForbidden) return false; throw error; }
  const grant = await env.uow.browserAutomation.get(action.request.identity.grantId);
  return grant?.kind === "grant" && live(grant, scope, at(env));
}
export async function pendingBrowserActions(env: SessionEnv, input: { caller: AiCaller; sessionId: string; limit?: number }, scope: BrowserServiceAuthority) {
  await session(env, input.caller, input.sessionId, scope, SessionAction.View);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) invalid("browser reconciliation limit must be within fifty");
  const records = await env.uow.browserAutomation.list("action", input.sessionId, 200);
  return records.filter((record): record is BrowserActionRecord => record.kind === "action" && record.state.phase === "queued" && record.request.deadlineAt > at(env) && record.request.identity.controllerInstanceId === scope.controller?.controllerInstanceId && record.request.identity.controllerEpoch === scope.controller.controllerEpoch).slice(0, limit).map(record => ({ actionId: record.id, state: record.state.phase }));
}
function base(env: SessionEnv, caller: AiCaller, sessionId: string, request: string, scope: BrowserServiceAuthority) { return { id: newId(), tenant: scope.tenant, sessionId, callerId: caller.id, requestId: request, revision: 1, createdAt: at(env), updatedAt: at(env) }; }
/** The refusal rule of a profile restriction for an origin, or undefined when it allows it. Names the profile, never its pattern list. */
function profileRefusal(restriction: BrowserProfileRestriction | undefined, origin: string): string | undefined {
  const verdict = browserRestrictionVerdict(restriction, origin);
  if (verdict === undefined) return undefined;
  return `rule: ${BrowserRefusalCode.ProfileRefused}: ${origin} ${verdict.rule === BrowserRestrictionRule.Deny ? "is in the deny list of" : "is not in the allow list of"} profile ${verdict.profileName}`;
}
/** The session's one live implicit grant: any public origin and a screenshot, for the lease length; it never appears in the Browser consent tab. */
async function mintImplicitGrant(env: SessionEnv, input: { caller: AiCaller; sessionId: string; requestId: string; allowedDomains?: readonly string[] }, scope: BrowserServiceAuthority): Promise<BrowserGrant> {
  const controller = scope.controller === null ? invalid("rule: the app's native browser is not connected (no live controller); restart the app") : browserControllerReference(scope.controller);
  if ((await env.uow.browserAutomation.list("grant", input.sessionId, 21)).length >= 20) invalid("rule: this session already holds 20 browser grants; start a new session");
  const grant: BrowserGrant = { kind: "grant", id: newId(), tenant: scope.tenant, sessionId: input.sessionId, callerId: input.caller.id, requestId: `implicit:${input.requestId}`, revision: 1, createdAt: at(env), updatedAt: at(env), navigation: { kind: "any_public" }, controller, screenshots: true, ...(input.allowedDomains === undefined ? {} : { allowedDomains: input.allowedDomains }), expiresAt: at(env) + BROWSER_CONTROLLER_LIMITS.leaseDurationMs, state: { phase: "approved" } };
  const stored = await env.uow.browserAutomation.add(grant);
  return stored.kind === "grant" ? stored : conflict();
}
export async function prepareBrowserAction(env: SessionEnv, input: { caller: AiCaller; sessionId: string; requestId: string; pageId?: string; action: BrowserAction; /** The tool call itself was approved by the person or by the session's permission mode: no per-origin consent is required, only a public http(s) origin. */ implicitConsent?: boolean; /** Trusted per-task domain allowlist (lowercase hostnames, `*.` wildcard); never a model argument. Absent keeps the grant's own authority unchanged. */ allowedDomains?: readonly string[]; /** Trusted host-set access profiles (like allowedDomains, never a model argument): deny wins, then an allow-list miss refuses, after the always-refused origin rules and before grant matching; a profile never mints consent. Absent = open to any public site. */ restriction?: BrowserProfileRestriction }, scope: BrowserServiceAuthority): Promise<BrowserActionRecord> {
  const allowedDomains = browserAllowedDomains(input.allowedDomains);
  await session(env, input.caller, input.sessionId, scope, SessionAction.Run);
  requestId(input.requestId);
  const restriction = input.restriction;
  const requestHash = defaultContentHash({ pageId: input.pageId ?? null, action: input.action, ...(allowedDomains === undefined ? {} : { allowedDomains }), ...(restriction === undefined ? {} : { profiles: restriction.profiles.map(profile => [profile.id, profile.revision]) }) });
  const prior = await env.uow.browserAutomation.byRequest("action", scope.tenant, input.sessionId, input.caller.id, input.requestId);
  if (prior) return prior.kind === "action" && prior.requestHash === requestHash ? prior : conflict();
  if ((await env.uow.browserAutomation.list("action", input.sessionId, 200)).length >= 200) invalid("browser action count ceiling reached");
  if (!scope.controller) invalid("native browser controller unavailable");
  browserControllerReference(scope.controller);
  let page: BrowserPage, grant: BrowserGrant;
  const actionId = newId();
  if (input.action.kind === "open") {
    if (input.pageId !== undefined) invalid("open creates a fresh automation page");
    let origin: string; try { origin = new URL(input.action.url).origin; } catch { return invalid("invalid browser URL"); }
    if (!domainAllows(allowedDomains, origin)) invalid(`rule: ${origin} is outside this task's allowed domains`);
    if (restriction !== undefined) {
      // the always-refused origin rules run first and a profile never widens them
      if (!navigationAllows({ kind: "any_public" }, origin)) invalid(`rule: only public http(s) origins can be opened; ${origin} is loopback, private, an IP address, a credentialed URL or another scheme`);
      const refusal = profileRefusal(restriction, origin);
      if (refusal !== undefined) invalid(refusal);
    }
    const grants = await env.uow.browserAutomation.list("grant", input.sessionId, 20);
    // a task allowlist is part of the grant: only a grant holding exactly that list (or, with no list given, any grant) can open the page
    let matched: BrowserGrant | undefined = grants.find((record): record is BrowserGrant => record.kind === "grant" && live(record, scope, at(env)) && navigationAllows(record.navigation, origin) && domainAllows(record.allowedDomains, origin) && (allowedDomains === undefined || defaultContentHash({ domains: record.allowedDomains ?? null }) === defaultContentHash({ domains: allowedDomains })));
    // a tool call the person approved (or bypassed) is itself the consent for a public http(s) origin: one implicit grant, no Browser consent tab entry needed
    if (!matched && input.implicitConsent === true) {
      if (!navigationAllows({ kind: "any_public" }, origin)) invalid(`rule: only public http(s) origins can be opened; ${origin} is loopback, private, an IP address, a credentialed URL or another scheme`);
      matched = await mintImplicitGrant(env, { ...input, ...(allowedDomains === undefined ? {} : { allowedDomains }) }, scope);
    }
    if (!matched) throw new SessionForbidden(AiErrorCode.ForbiddenScope, `rule: no consent grant for origin ${origin}. Approve this exact origin in Automation scripts > Browser consent`);
    grant = matched;
    const pages = await env.uow.browserAutomation.list("page", input.sessionId, 200);
    if (pages.some(record => record.kind === "page" && record.identity.grantId === grant.id && record.state.phase !== "closed")) return conflict();
    const created = base(env, input.caller, input.sessionId, input.requestId, scope);
    page = { ...created, kind: "page", identity: { tenant: scope.tenant, sessionId: input.sessionId, paneId: newId(), instanceId: newId(), controllerInstanceId: scope.controller!.controllerInstanceId, controllerEpoch: scope.controller!.controllerEpoch, leaseEpoch: 1, grantId: grant.id, expiresAt: grant.expiresAt }, cleanup: { operationId: newId(), fixture: grant.navigation.kind === "owned_local_fixture" ? { fixtureGrantId: grant.navigation.fixtureGrantId, listenerIdentity: grant.navigation.listenerIdentity, listenerGeneration: grant.navigation.listenerGeneration } : null, phase: "retained" }, state: { phase: "busy", actionId, prior: null } };
    const stored = await env.uow.browserAutomation.add(page);
    if (stored.kind !== "page" || stored.id !== page.id) return conflict();
  } else {
    const record = input.pageId === undefined ? null : await owned(env, input.caller, input.pageId, scope, SessionAction.Run);
    if (record?.kind !== "page" || record.sessionId !== input.sessionId) return missing();
    page = record;
    const found = await env.uow.browserAutomation.get(page.identity.grantId);
    if (found?.kind !== "grant" || !live(found, scope, at(env)) || page.identity.controllerInstanceId !== scope.controller!.controllerInstanceId || page.identity.controllerEpoch !== scope.controller!.controllerEpoch) return missing();
    grant = found;
    if (page.state.phase === "busy" || page.state.phase === "closed") return conflict();
    if (page.state.phase === "awaiting_person" && input.action.kind !== "close") invalid(`rule: this page is waiting for the person to sign in (${BrowserRefusalCode.NotActionable}); only close is accepted until they resume it`);
    if (input.action.kind === "navigate" && !domainAllows(grant.allowedDomains, URL.canParse(input.action.url) ? new URL(input.action.url).origin : "")) invalid("rule: that origin is outside this task's allowed domains");
    if (input.action.kind === "navigate" && restriction !== undefined) {
      const refusal = profileRefusal(restriction, URL.canParse(input.action.url) ? new URL(input.action.url).origin : "");
      if (refusal !== undefined) invalid(refusal);
    }
    const observed = observedBrowserPage(page.state);
    if (observed === null ? input.action.kind !== "snapshot" : input.action.expectedPageEpoch !== observed.pageEpoch) return conflict();
    if (page.state.phase === "uncertain" && input.action.kind !== "snapshot" && input.action.kind !== "close") return conflict();
    if ("documentId" in input.action && input.action.documentId !== observed?.documentId) return conflict();
    if (input.action.kind === "click" || input.action.kind === "type") {
      const target = input.action;
      const snapshot = page.state.phase === "ready" ? page.state.observation.snapshot : null;
      if (!snapshot || snapshot.snapshotId !== target.snapshotId || !snapshot.nodes.some(node => node.elementRef === target.elementRef)) return conflict();
    }
    page = await save(env, { ...page, state: { phase: "busy", actionId, prior: page.state.phase === "ready" ? page.state.observation : page.state.phase === "awaiting_person" ? page.state.prior : observed === null ? null : { page: observed, snapshot: null } } });
  }
  const request = browserControllerRequest({ identity: page.identity, actionId, cleanupOperationId: page.cleanup.operationId, deadlineAt: Math.min(at(env) + BROWSER_CONTROLLER_LIMITS.actionDurationMs, grant.expiresAt), authority: { navigation: grant.navigation, screenshots: grant.screenshots || input.implicitConsent === true }, action: input.action });
  const action: BrowserActionRecord = { ...base(env, input.caller, input.sessionId, input.requestId, scope), id: actionId, kind: "action", caller: { ...input.caller }, pageId: page.id, requestHash, ...(restriction === undefined ? {} : { restriction }), request, state: { phase: "queued" } };
  const stored = await env.uow.browserAutomation.add(action);
  return stored.kind === "action" && stored.id === action.id ? stored : conflict();
}
/** Private native claim: consumes queued once. A reconnect never turns claimed back into queued. */
export async function claimBrowserAction(env: SessionEnv, actionId: string, reference: BrowserControllerReference, scope: BrowserServiceAuthority) {
  const action = await env.uow.browserAutomation.get(actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== "queued" || action.request.deadlineAt <= at(env) || action.request.identity.controllerInstanceId !== reference.controllerInstanceId || action.request.identity.controllerEpoch !== reference.controllerEpoch || reference.controllerInstanceId !== scope.controller?.controllerInstanceId || reference.controllerEpoch !== scope.controller.controllerEpoch) return null;
  if (!(await browserActionAuthorized(env, action, scope))) return null;
  const grant = await env.uow.browserAutomation.get(action.request.identity.grantId);
  const page = await env.uow.browserAutomation.get(action.pageId);
  if (grant?.kind !== "grant" || !live(grant, scope, at(env)) || page?.kind !== "page" || page.state.phase !== "busy" || page.state.actionId !== action.id) return null;
  await save(env, { ...action, state: nextBrowserAction(action.state, { kind: "claim" }) });
  return action.request;
}
function accepts(action: BrowserActionRecord, receipt: BrowserActionReceipt): boolean {
  if (receipt.kind === "refused" || receipt.kind === "uncertain") return true;
  switch (action.request.action.kind) {
    case "open": case "navigate": return receipt.kind === "opened";
    case "click": case "type": return receipt.kind === "acted" || receipt.kind === "opened";
    case "snapshot": return receipt.kind === "snapshot";
    case "screenshot": return receipt.kind === "screenshot";
    case "close": return receipt.kind === "closed";
  }
}
/** The origin of the page's latest opened document, from its terminal open or navigate receipts; null when none is recorded. */
async function pageOrigin(env: SessionEnv, page: BrowserPage): Promise<string | null> {
  let latest: { at: number; url: string } | null = null;
  for (const record of await env.uow.browserAutomation.list("action", page.sessionId, 200)) {
    if (record.kind !== "action" || record.pageId !== page.id || record.state.phase !== "terminal" || record.state.receipt.kind !== "opened") continue;
    if (latest === null || record.updatedAt >= latest.at) latest = { at: record.updatedAt, url: record.state.receipt.url };
  }
  try { return latest === null ? null : new URL(latest.url).origin; } catch { return null; }
}
export async function acceptBrowserReceipt(env: SessionEnv, value: BrowserActionReceipt, scope: BrowserServiceAuthority): Promise<BrowserActionRecord | null> {
  const receipt = browserActionReceipt(value);
  const action = await env.uow.browserAutomation.get(receipt.actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== "claimed" || !browserControllerIdentityMatches(action.request.identity, receipt.identity) || !accepts(action, receipt) || receipt.identity.controllerInstanceId !== scope.controller?.controllerInstanceId || receipt.identity.controllerEpoch !== scope.controller.controllerEpoch) return null;
  if (action.request.deadlineAt <= at(env)) return stopAction(env, action, "expired");
  if (!(await browserActionAuthorized(env, action, scope))) return null;
  const page = await env.uow.browserAutomation.get(action.pageId);
  const grant = await env.uow.browserAutomation.get(receipt.identity.grantId);
  if (page?.kind !== "page" || page.state.phase !== "busy" || page.state.actionId !== action.id || grant?.kind !== "grant" || !live(grant, scope, at(env))) return null;
  if ("url" in receipt) {
    const origin = new URL(receipt.url).origin;
    if (!navigationAllows(grant.navigation, origin) || !domainAllows(grant.allowedDomains, origin) || profileRefusal(action.restriction, origin) !== undefined) return null;
  }
  if ("pageEpoch" in receipt && action.request.action.kind !== "open") {
    const expected = action.request.action.expectedPageEpoch;
    if (receipt.pageEpoch < expected || receipt.pageEpoch === expected && page.state.prior !== null && receipt.documentId !== page.state.prior.page.documentId) return null;
  }
  if (receipt.kind === "refused" && receipt.currentPage && action.request.action.kind !== "open") {
    const expected = action.request.action.expectedPageEpoch;
    if (receipt.currentPage.pageEpoch < expected || receipt.currentPage.pageEpoch === expected && page.state.prior !== null && receipt.currentPage.documentId !== page.state.prior.page.documentId) return null;
  }
  const saved = await save(env, { ...action, state: nextBrowserAction(action.state, { kind: "receipt", receipt }) });
  if (saved.state.phase === "capture_pending") {
    await env.uow.browserAutomation.add({ kind: "capture", id: browserCaptureId(action.id), tenant: action.tenant, sessionId: action.sessionId, callerId: action.callerId, requestId: action.id, pageId: action.pageId, actionId: action.id, identity: { ...action.request.identity }, candidate: { ...saved.state.receipt.capture }, nativeRelease: "pending", state: { phase: "awaiting_bytes" }, revision: 1, createdAt: at(env), updatedAt: at(env) });
    return saved;
  }
  let state: BrowserPage["state"];
  if (receipt.kind === "closed") state = { phase: "closed", reason: "closed" };
  else if (receipt.kind === "uncertain") state = { phase: "uncertain", page: page.state.prior?.page ?? null };
  else if (receipt.kind === "refused") {
    if (receipt.code === BrowserRefusalCode.LeaseRevoked || receipt.code === BrowserRefusalCode.AuthorityUnavailable) state = { phase: "closed", reason: receipt.code };
    else if (receipt.code === BrowserRefusalCode.StalePage && receipt.currentPage) state = { phase: "ready", observation: { page: receipt.currentPage, snapshot: null } };
    else state = page.state.prior ? { phase: "ready", observation: { ...page.state.prior, snapshot: receipt.code === BrowserRefusalCode.StaleElement || receipt.code === BrowserRefusalCode.StaleSnapshot ? null : page.state.prior.snapshot } } : { phase: "uncertain", page: null };
  }
  else {
    const observation: BrowserReadyPage = { page: { pageEpoch: receipt.pageEpoch, documentId: receipt.documentId }, snapshot: receipt.kind === "snapshot" ? receipt : null };
    state = { phase: "ready", observation };
    // a snapshot of a login wall hands the page to the person: no action runs until they resume it
    if (receipt.kind === "snapshot" && detectLoginWall(receipt.nodes)) {
      const origin = await pageOrigin(env, page);
      if (origin !== null) state = nextBrowserPage(state, { kind: "login_wall_detected", origin, pageEpoch: receipt.pageEpoch });
    }
  }
  await save(env, { ...page, state });
  return saved;
}

/** Host/authorized stop settles observation honestly; claimed mutations cannot be reported as never dispatched. */
async function stopAction(env: SessionEnv, action: BrowserActionRecord, reason: "cancelled" | "expired" | "revoked"): Promise<BrowserActionRecord> {
  if (action.state.phase === "terminal") return action;
  const receipt: BrowserActionReceipt = action.state.phase === "queued"
    ? { kind: "refused", identity: action.request.identity, actionId: action.id, code: reason === "expired" ? BrowserRefusalCode.Expired : reason === "revoked" ? BrowserRefusalCode.LeaseRevoked : BrowserRefusalCode.CancelledBeforeDispatch }
    : { kind: "uncertain", identity: action.request.identity, actionId: action.id, code: BrowserUncertainCode.CancelledAfterDispatch };
  const saved = await save(env, { ...action, state: { phase: "terminal", receipt } });
  const page = await env.uow.browserAutomation.get(action.pageId);
  if (page?.kind === "page" && page.state.phase === "busy" && page.state.actionId === action.id) {
    const state: BrowserPage["state"] = reason === "revoked" ? { phase: "closed", reason }
      : receipt.kind === "uncertain" ? { phase: "uncertain", page: page.state.prior?.page ?? null }
      : page.state.prior ? { phase: "ready", observation: page.state.prior } : { phase: "closed", reason };
    const cleanup = action.state.phase === "queued" && action.request.action.kind === "open" && page.state.prior === null ? { ...page.cleanup, phase: "confirmed" as const } : page.cleanup;
    await save(env, { ...page, state, cleanup });
  }
  return saved;
}
export async function cancelBrowserAction(env: SessionEnv, input: { caller: AiCaller; actionId: string }, scope: BrowserServiceAuthority) {
  const record = await owned(env, input.caller, input.actionId, scope, SessionAction.Run);
  if (record.kind !== "action") return missing();
  return stopAction(env, record, "cancelled");
}
export async function revokeBrowserGrant(env: SessionEnv, input: { caller: AiCaller; grantId: string; expectedRevision: number }, scope: BrowserServiceAuthority): Promise<BrowserGrant> {
  const record = await owned(env, input.caller, input.grantId, scope, SessionAction.Admin);
  if (record.kind !== "grant") return missing();
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must revoke visible browser authority");
  if (record.state.phase === "revoked") return record;
  if (record.revision !== input.expectedRevision) return conflict();
  const grant = await save(env, { ...record, state: { phase: "revoked" } });
  for (const candidate of await env.uow.browserAutomation.list("action", record.sessionId, 200)) {
    if (candidate.kind === "action" && candidate.request.identity.grantId === grant.id && candidate.state.phase !== "terminal") await stopAction(env, candidate, "revoked");
  }
  for (const candidate of await env.uow.browserAutomation.list("page", record.sessionId, 200)) {
    if (candidate.kind === "page" && candidate.identity.grantId === grant.id && candidate.state.phase !== "closed") await save(env, { ...candidate, state: { phase: "closed", reason: "revoked" } });
  }
  return grant;
}
export async function revokePublicBrowserGrant(env: SessionEnv, input: { caller: AiCaller; grantId: string; expectedRevision: number }, scope: BrowserServiceAuthority) {
  const record = await owned(env, input.caller, input.grantId, scope, SessionAction.Admin);
  if (record.kind !== "grant" || record.navigation.kind !== "approved_origins") return missing();
  return browserConsentView(await revokeBrowserGrant(env, input, scope), scope, at(env));
}
/** Trusted reconciliation only; neither callers nor model tools supply lifecycle states. */
export async function reconcileBrowserActions(env: SessionEnv, sessionId: string, scope: BrowserServiceAuthority): Promise<void> {
  for (const record of await env.uow.browserAutomation.list("action", sessionId, 200)) {
    if (record.kind !== "action" || record.tenant !== scope.tenant || record.state.phase === "terminal") continue;
    const grant = await env.uow.browserAutomation.get(record.request.identity.grantId);
    if (grant?.kind !== "grant" || !(await browserActionAuthorized(env, record, scope)) || scope.controller?.controllerInstanceId !== record.request.identity.controllerInstanceId || scope.controller.controllerEpoch !== record.request.identity.controllerEpoch) await stopAction(env, record, "revoked");
    else if (record.request.deadlineAt <= at(env)) await stopAction(env, record, "expired");
  }
}
/** Native cleanup fact, independently fenced from input admission, action deadlines and PNG release. */
export async function acceptBrowserPageRelease(env: SessionEnv, value: BrowserPageRelease, scope: BrowserServiceAuthority): Promise<BrowserPage | null> {
  const receipt = browserPageRelease(value);
  const controller = scope.cleanupController ?? scope.controller;
  if (receipt.identity.tenant !== scope.tenant || receipt.identity.controllerInstanceId !== controller?.controllerInstanceId || receipt.identity.controllerEpoch !== controller.controllerEpoch) return null;
  const records = await env.uow.browserAutomation.list("page", receipt.identity.sessionId, 200);
  let page = records.find((record): record is BrowserPage => record.kind === "page" && record.tenant === scope.tenant && browserControllerIdentityMatches(record.identity, receipt.identity));
  if (!page || page.cleanup.operationId !== receipt.cleanupOperationId || defaultContentHash(page.cleanup.fixture === null ? null : { ...page.cleanup.fixture }) !== defaultContentHash(receipt.fixture === null ? null : { ...receipt.fixture })) return null;
  if (page.cleanup.phase === "confirmed") return page;
  if (page.state.phase === "busy") {
    const action = await env.uow.browserAutomation.get(page.state.actionId);
    if (action?.kind === "action") await stopAction(env, action, "revoked");
    const current = await env.uow.browserAutomation.get(page.id);
    if (current?.kind !== "page") return null;
    page = current;
  }
  return save(env, { ...page, cleanup: { ...page.cleanup, phase: receipt.kind === "closed" ? "confirmed" : "unconfirmed" }, state: { phase: "closed", reason: receipt.kind } });
}
/** The person handed a page that waited at a login wall back to the agent: it becomes ready without a snapshot, so the next action must snapshot first. A page not waiting is returned unchanged. */
export async function resumeBrowserPage(env: SessionEnv, input: { caller: AiCaller; pageId: string }, scope: BrowserServiceAuthority): Promise<BrowserPage> {
  if (input.caller.kind !== AiCallerKind.User) throw new SessionForbidden(AiErrorCode.ForbiddenScope, "a person must resume a page that waits for them");
  const record = await owned(env, input.caller, input.pageId, scope, SessionAction.Run);
  if (record.kind !== "page") return missing();
  const state = nextBrowserPage(record.state, { kind: "person_resumed" });
  return state === record.state ? record : save(env, { ...record, state });
}
