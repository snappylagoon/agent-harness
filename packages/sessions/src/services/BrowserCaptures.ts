import { createHash } from "node:crypto";
import { AiErrorCode, BrowserRefusalCode, browserControllerIdentityMatches, BROWSER_CONTROLLER_LIMITS, withTimeout, type AiCaller, type BrowserControllerOperation, type BrowserControllerReference, type BrowserCaptureRelease } from "@agent-harness/core";
import type { BrowserActionRecord, BrowserCaptureRecord, BrowserAutomationRecord } from "../browser/State";
import { browserCaptureId as captureId, nextBrowserAction, nextBrowserCapture } from "../browser/State";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { readAutomationBytes, type AutomationTransactions } from "./AutomationArtifacts";
import { browserActionAuthorized, getBrowserRecord, type BrowserServiceAuthority } from "./BrowserAutomation";
import { attachFile, requireFileStore } from "./SessionFiles";
import { releaseFileBlobs } from "./SessionFileBlobs";
import { putOwnedBlob } from "./BlobOwnership";
import { loadSession, withSessionCleanupActivity, type SessionEnv } from "./Support";
import { SessionAction } from "../Access";

export const BROWSER_CAPTURE_LIMITS = { count: 32, totalBytes: 64 * 1024 * 1024 } as const;
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const refused = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };
const conflict = (): never => { throw new SessionConflict(AiErrorCode.VersionConflict, "browser capture authority or revision changed"); };
async function save<T extends BrowserAutomationRecord>(env: SessionEnv, record: T): Promise<T> {
  const next = { ...record, revision: record.revision + 1, updatedAt: env.clock.now().getTime() };
  if (!(await env.uow.browserAutomation.replace(next, record.revision))) return conflict();
  return next;
}
function verify(data: Uint8Array, candidate: BrowserCaptureRecord["candidate"]): void {
  const png = Buffer.from(data);
  if (data.byteLength !== candidate.bytes || hash(data) !== candidate.sha256 || png.length < 33 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR" || png.readUInt32BE(16) !== candidate.width || png.readUInt32BE(20) !== candidate.height || candidate.width * candidate.height > BROWSER_CONTROLLER_LIMITS.capturePixels) refused("browser PNG differs from its capture receipt");
}
async function pending(env: SessionEnv, actionId: string, scope: BrowserServiceAuthority): Promise<BrowserActionRecord & { state: Extract<BrowserActionRecord["state"], { phase: "capture_pending" }> }> {
  const action = await env.uow.browserAutomation.get(actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== "capture_pending" || action.request.deadlineAt <= env.clock.now().getTime() || action.request.identity.controllerInstanceId !== scope.controller?.controllerInstanceId || action.request.identity.controllerEpoch !== scope.controller.controllerEpoch || !(await browserActionAuthorized(env, action, scope))) return conflict();
  const page = await env.uow.browserAutomation.get(action.pageId);
  if (page?.kind !== "page" || page.state.phase !== "busy" || page.state.actionId !== action.id || !action.request.authority.screenshots) return conflict();
  return { ...action, state: action.state };
}
async function finish(env: SessionEnv, capture: BrowserCaptureRecord, scope: BrowserServiceAuthority): Promise<void> {
  if (capture.state.phase !== "ready" || capture.nativeRelease !== "released") return;
  const action = await env.uow.browserAutomation.get(capture.actionId);
  if (action?.kind !== "action" || action.state.phase !== "capture_pending" || action.request.deadlineAt <= env.clock.now().getTime() || !(await browserActionAuthorized(env, action, scope))) return;
  const page = await env.uow.browserAutomation.get(action.pageId);
  if (page?.kind !== "page" || page.state.phase !== "busy" || page.state.actionId !== action.id) return;
  await save(env, { ...action, state: nextBrowserAction(action.state, { kind: "capture_committed" }) });
  await save(env, { ...page, state: { phase: "ready", observation: { page: { pageEpoch: action.state.receipt.pageEpoch, documentId: action.state.receipt.documentId }, snapshot: null } } });
}
export class BrowserCaptureService {
  constructor(private readonly transaction: AutomationTransactions, private readonly authority: () => BrowserServiceAuthority) {}
  async capture(reference: BrowserControllerReference & { actionId: string; artifactId: string }, stream: ReadableStream<Uint8Array>, operation: BrowserControllerOperation): Promise<void> {
    await operation.assertCurrent();
    const action = await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const current = await pending(env, reference.actionId, this.authority());
      if (current.request.identity.controllerInstanceId !== reference.controllerInstanceId || current.request.identity.controllerEpoch !== reference.controllerEpoch || current.state.receipt.capture.artifactId !== reference.artifactId) return conflict();
      return current;
    });
    const data = await withTimeout(30, signal => readAutomationBytes(stream, action.state.receipt.capture.bytes, AbortSignal.any([operation.signal, signal])));
    verify(data, action.state.receipt.capture);
    await operation.assertCurrent();
    const id = captureId(action.id);
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const current = await pending(env, action.id, this.authority());
      await env.uow.sessions.get(current.sessionId, { lock: true });
      const prior = await env.uow.browserAutomation.get(id);
      if (prior?.kind !== "capture" || prior.candidate.sha256 !== current.state.receipt.capture.sha256 || !browserControllerIdentityMatches(prior.identity, current.request.identity)) return conflict();
      if (prior.state.phase !== "awaiting_bytes") return;
      const captures = (await env.uow.browserAutomation.list("capture", action.sessionId, 200)).filter((item): item is BrowserCaptureRecord => item.kind === "capture" && ["staged", "stored", "ready", "cleanup_pending"].includes(item.state.phase));
      if (captures.length >= BROWSER_CAPTURE_LIMITS.count || captures.reduce((sum, item) => sum + (item.state.phase === "cleaned" ? 0 : item.candidate.bytes), data.byteLength) > BROWSER_CAPTURE_LIMITS.totalBytes) refused("browser capture quota exhausted");
      await save(env, { ...prior, state: nextBrowserCapture(prior.state, { kind: "stage", dataBase64: Buffer.from(data).toString("base64") }) });
    });
    await this.persist(id, operation);
  }
  async persist(id: string, operation: BrowserControllerOperation): Promise<void> {
    return withSessionCleanupActivity(this.transaction, () => this.persistOwned(id, operation));
  }
  private async persistOwned(id: string, operation: BrowserControllerOperation): Promise<void> {
    await operation.assertCurrent();
    const staged = await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const capture = await env.uow.browserAutomation.get(id);
      if (capture?.kind !== "capture" || capture.state.phase === "cleaned" || capture.state.phase === "cleanup_pending" || capture.state.phase === "discarded" || capture.state.phase === "awaiting_bytes") return conflict();
      if (capture.state.phase !== "ready") await pending(env, capture.actionId, this.authority());
      return { capture, beginCleanupActivity: env.beginCleanupActivity, store: requireFileStore(env) };
    });
    if (staged.capture.state.phase === "ready") return;
    if (staged.capture.state.phase !== "staged" && staged.capture.state.phase !== "stored") return conflict();
    const data = Buffer.from(staged.capture.state.dataBase64, "base64"); verify(data, staged.capture.candidate);
    const blob = await withTimeout(30, () => putOwnedBlob(work => this.transaction(env => work(env.uow)), staged.store, { tenant: staged.capture.tenant, data, sha256: staged.capture.candidate.sha256, maxBytes: staged.capture.candidate.bytes }, "BrowserCaptures:" + id, staged.beginCleanupActivity));
    if (blob.bytes !== data.byteLength || blob.sha256 !== staged.capture.candidate.sha256) refused("browser capture store metadata mismatch");
    await operation.assertCurrent();
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      if (requireFileStore(env) !== staged.store) return conflict();
      const current = await env.uow.browserAutomation.get(id);
      if (current?.kind !== "capture" || current.state.phase === "cleaned" || current.state.phase === "cleanup_pending" || current.state.phase === "discarded" || current.state.phase === "awaiting_bytes") return conflict();
      if (current.state.phase === "ready") return;
      await pending(env, current.actionId, this.authority());
      await save(env, { ...current, state: nextBrowserCapture(current.state, { kind: "store", blobKey: blob.key }) });
    });
    await operation.assertCurrent();
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      if (requireFileStore(env) !== staged.store) return conflict();
      const current = await env.uow.browserAutomation.get(id);
      if (current?.kind !== "capture" || current.state.phase === "cleaned" || current.state.phase === "cleanup_pending" || current.state.phase === "discarded" || current.state.phase === "staged" || current.state.phase === "awaiting_bytes") return conflict();
      if (current.state.phase === "ready") return;
      await pending(env, current.actionId, this.authority());
      const ready = await save(env, { ...current, state: nextBrowserCapture(current.state, { kind: "commit" }) });
      await finish(env, ready, this.authority());
    });
  }
  async release(receipt: BrowserCaptureRelease, operation: BrowserControllerOperation): Promise<void> {
    await operation.assertCurrent();
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const scope = this.authority(), controller = scope.cleanupController ?? scope.controller;
      if (receipt.identity.tenant !== scope.tenant || receipt.identity.controllerInstanceId !== controller?.controllerInstanceId || receipt.identity.controllerEpoch !== controller.controllerEpoch) return conflict();
      const action = await env.uow.browserAutomation.get(receipt.actionId);
      if (action?.kind !== "action" || action.request.action.kind !== "screenshot" || !browserControllerIdentityMatches(action.request.identity, receipt.identity) || (action.state.phase !== "capture_pending" && action.state.phase !== "terminal")) return conflict();
      const current = await env.uow.browserAutomation.get(captureId(action.id));
      if (current?.kind !== "capture" || current.candidate.artifactId !== receipt.artifactId || !browserControllerIdentityMatches(current.identity, receipt.identity)) return conflict();
      if (current.nativeRelease === "released") return;
      const saved = await save(env, { ...current, nativeRelease: receipt.kind, state: nextBrowserCapture(current.state, { kind: "discard" }) });
      if (saved.state.phase === "discarded" && saved.nativeRelease === "released" && action.state.phase === "capture_pending") {
        await save(env, { ...action, state: { phase: "terminal", receipt: { kind: "refused", identity: action.request.identity, actionId: action.id, code: BrowserRefusalCode.CaptureUnavailable } } });
        const page = await env.uow.browserAutomation.get(action.pageId);
        if (page?.kind === "page" && page.state.phase === "busy" && page.state.actionId === action.id) await save(env, { ...page, state: { phase: "ready", observation: { page: { pageEpoch: action.state.receipt.pageEpoch, documentId: action.state.receipt.documentId }, snapshot: null } } });
      }
      await finish(env, saved, scope);
    });
  }
  async reconcile(id: string): Promise<void> {
    return withSessionCleanupActivity(this.transaction, () => this.reconcileOwned(id));
  }
  private async reconcileOwned(id: string): Promise<void> {
    const staged = await this.transaction(async env => {
      const capture = await env.uow.browserAutomation.get(id);
      if (capture?.kind !== "capture" || capture.nativeRelease !== "released" || capture.state.phase === "ready" || capture.state.phase === "cleaned" || capture.state.phase === "discarded" || capture.state.phase === "awaiting_bytes") return null;
      const action = await env.uow.browserAutomation.get(capture.actionId);
      if (action?.kind === "action" && action.state.phase === "capture_pending" && action.request.deadlineAt > env.clock.now().getTime() && await browserActionAuthorized(env, action, this.authority())) return null;
      return { capture, beginCleanupActivity: env.beginCleanupActivity, store: requireFileStore(env) };
    });
    if (!staged) return;
    let blobKey: string;
    if (staged.capture.state.phase === "staged") {
      const data = Buffer.from(staged.capture.state.dataBase64, "base64"); verify(data, staged.capture.candidate);
      blobKey = (await withTimeout(30, () => putOwnedBlob(work => this.transaction(env => work(env.uow)), staged.store, { tenant: staged.capture.tenant, data, sha256: staged.capture.candidate.sha256, maxBytes: staged.capture.candidate.bytes }, "BrowserCaptures:" + id, staged.beginCleanupActivity))).key;
    } else if (staged.capture.state.phase === "stored" || staged.capture.state.phase === "cleanup_pending") blobKey = staged.capture.state.blobKey;
    else return;
    await this.transaction(async env => {
      if (requireFileStore(env) !== staged.store) return conflict();
      const current = await env.uow.browserAutomation.get(id);
      if (current?.kind !== "capture" || current.nativeRelease !== "released" || current.state.phase === "ready") return conflict();
      if (current.state.phase !== "cleanup_pending") await save(env, { ...current, state: nextBrowserCapture(current.state, { kind: "abandon", blobKey }) });
    });
    const report = await this.transaction(async env => {
      if (requireFileStore(env) !== staged.store) return conflict();
      return releaseFileBlobs(env, [{ tenant: staged.capture.tenant, sha256: staged.capture.candidate.sha256, storeKey: blobKey }]);
    });
    if (report.failed.length === 0) await this.transaction(async env => {
      const current = await env.uow.browserAutomation.get(id);
      if (current?.kind === "capture" && current.state.phase === "cleanup_pending") await save(env, { ...current, state: nextBrowserCapture(current.state, { kind: "clean" }) });
    });
  }
}

export function browserCaptureView(capture: BrowserCaptureRecord) {
  return { id: capture.id, sessionId: capture.sessionId, pageId: capture.pageId, actionId: capture.actionId, ...capture.candidate, createdAt: capture.createdAt };
}
export async function getBrowserCapture(env: SessionEnv, input: { caller: AiCaller; captureId: string }, scope: BrowserServiceAuthority) {
  const record = await getBrowserRecord(env, { caller: input.caller, id: input.captureId }, scope);
  if (record.kind !== "capture" || record.state.phase !== "ready") throw new SessionNotFound(AiErrorCode.BrowserResourceNotFound, "browser capture unavailable");
  return record;
}
export async function readBrowserCapture(env: SessionEnv, input: { caller: AiCaller; captureId: string }, scope: BrowserServiceAuthority) {
  const capture = await getBrowserCapture(env, input, scope);
  if (capture.state.phase !== "ready") return conflict();
  const stream = await requireFileStore(env).get(capture.tenant, capture.state.blobKey);
  if (!stream) throw new SessionNotFound(AiErrorCode.BrowserResourceNotFound, "browser capture bytes unavailable");
  const data = await readAutomationBytes(stream, capture.candidate.bytes, AbortSignal.timeout(30_000)); verify(data, capture.candidate);
  return { capture: browserCaptureView(capture), data };
}
export async function listBrowserCaptures(env: SessionEnv, input: { caller: AiCaller; sessionId: string }, scope: BrowserServiceAuthority) {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  if (session.tenant !== scope.tenant) throw new SessionNotFound(AiErrorCode.BrowserResourceNotFound, "browser captures unavailable");
  const captures = await env.uow.browserAutomation.list("capture", session.id, 200);
  return { items: captures.filter((item): item is BrowserCaptureRecord => item.kind === "capture" && item.tenant === scope.tenant && item.state.phase === "ready").map(browserCaptureView) };
}
export async function promoteBrowserCapture(env: SessionEnv, input: { caller: AiCaller; captureId: string }, scope: BrowserServiceAuthority) {
  const capture = await getBrowserCapture(env, input, scope);
  await loadSession(env, capture.sessionId, input.caller, { action: SessionAction.Run });
  const read = await readBrowserCapture(env, input, scope);
  return attachFile(env, { caller: input.caller, sessionId: capture.sessionId, name: `${capture.id}.png`, mediaType: "image/png", data: read.data });
}
