import { createHash } from "node:crypto";
import { AiErrorCode, COMPUTER_CONTROLLER_LIMITS, withTimeout, computerControllerIdentityMatches, type AiCaller, type ComputerControllerIdentity } from "@agent-harness/core";
import { ComputerActionPhase, ComputerTargetPhase, computerCaptureId, type ComputerActionRecord, type ComputerCaptureRecord } from "../computer/State";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { readAutomationBytes, type AutomationTransactions } from "./AutomationArtifacts";
import { BROWSER_CAPTURE_LIMITS } from "./BrowserCaptures";
import { advanceComputerCapture, computerActionAuthorized, getComputerRecord, type ComputerServiceAuthority } from "./ComputerAutomation";
import { releaseFileBlobs } from "./SessionFileBlobs";
import { requireFileStore } from "./SessionFiles";
import type { SessionEnv } from "./Support";

/** The same count and total-bytes ceilings as the browser captures of one session. */
export const COMPUTER_CAPTURE_LIMITS = BROWSER_CAPTURE_LIMITS;
type Reference = Pick<ComputerControllerIdentity, "controllerInstanceId" | "controllerEpoch">;
/** Every private call is checked again before it commits. */
export interface ComputerCaptureOperation { readonly signal: AbortSignal; assertCurrent(): Promise<void> }
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const refused = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };
const conflict = (): never => { throw new SessionConflict(AiErrorCode.VersionConflict, "computer capture authority or revision changed"); };
const PNG_SIGNATURE = "89504e470d0a1a0a";

/** The PNG is checked against its receipt before any blob put: signature, IHDR size, byte count and sha256. No decoding of the pixels. */
export function verifyComputerPng(data: Uint8Array, candidate: ComputerCaptureRecord["candidate"]): void {
  const png = Buffer.from(data);
  const ok = data.byteLength <= COMPUTER_CONTROLLER_LIMITS.captureBytes && data.byteLength === candidate.bytes && hash(data) === candidate.sha256
    && png.length >= 33 && png.subarray(0, 8).toString("hex") === PNG_SIGNATURE && png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR"
    && png.readUInt32BE(16) === candidate.width && png.readUInt32BE(20) === candidate.height && candidate.width * candidate.height <= COMPUTER_CONTROLLER_LIMITS.capturePixels;
  if (!ok) refused("computer PNG differs from its capture receipt");
}

type PendingAction = ComputerActionRecord & { state: Extract<ComputerActionRecord["state"], { phase: "capture_pending" }> };
/** The screenshot action waits for its bytes, within its deadline, for the controller connected now, and its grant is still live. */
async function pending(env: SessionEnv, actionId: string, scope: ComputerServiceAuthority): Promise<PendingAction> {
  const action = await env.uow.computerAutomation.get(actionId);
  if (action?.kind !== "action" || action.tenant !== scope.tenant || action.state.phase !== ComputerActionPhase.CapturePending || action.request.deadlineAt <= env.clock.now().getTime()
    || action.request.identity.controllerInstanceId !== scope.controller?.controllerInstanceId || action.request.identity.controllerEpoch !== scope.controller.controllerEpoch || !(await computerActionAuthorized(env, action, scope))) return conflict();
  const target = action.targetId === null ? null : await env.uow.computerAutomation.get(action.targetId);
  if (target?.kind !== "target" || target.state.phase !== ComputerTargetPhase.Busy || target.state.actionId !== action.id) return conflict();
  return { ...action, state: action.state };
}

/** Host effects outside SQL units: bytes -> verified -> staged -> stored -> ready (the action commits once the native buffer is released too). */
export class ComputerCaptureService {
  constructor(private readonly transaction: AutomationTransactions, private readonly authority: () => ComputerServiceAuthority) {}
  async capture(reference: Reference & { actionId: string; artifactId: string }, data: Uint8Array, operation: ComputerCaptureOperation): Promise<void> {
    await operation.assertCurrent();
    const action = await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const current = await pending(env, reference.actionId, this.authority());
      if (current.request.identity.controllerInstanceId !== reference.controllerInstanceId || current.request.identity.controllerEpoch !== reference.controllerEpoch || current.state.receipt.capture.artifactId !== reference.artifactId) return conflict();
      return current;
    });
    if (data.byteLength > COMPUTER_CONTROLLER_LIMITS.captureBytes) refused("computer PNG exceeds its byte ceiling");
    verifyComputerPng(data, action.state.receipt.capture);
    await operation.assertCurrent();
    const id = computerCaptureId(action.id);
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const current = await pending(env, action.id, this.authority());
      await env.uow.sessions.get(current.sessionId, { lock: true });
      const prior = await env.uow.computerAutomation.get(id);
      if (prior?.kind !== "capture" || prior.candidate.sha256 !== current.state.receipt.capture.sha256 || !computerControllerIdentityMatches(prior.identity, current.request.identity)) return conflict();
      if (prior.state.phase !== "awaiting_bytes") return;
      const held = (await env.uow.computerAutomation.list("capture", action.sessionId, 200)).filter((item): item is ComputerCaptureRecord => item.kind === "capture" && ["staged", "stored", "ready", "cleanup_pending"].includes(item.state.phase));
      if (held.length >= COMPUTER_CAPTURE_LIMITS.count || held.reduce((sum, item) => sum + item.candidate.bytes, data.byteLength) > COMPUTER_CAPTURE_LIMITS.totalBytes) refused("computer capture quota exhausted");
      await advanceComputerCapture(env, { captureId: id, event: { kind: "stage", dataBase64: Buffer.from(data).toString("base64") } }, this.authority());
    });
    try { await this.persist(id, operation); }
    catch (error) { await this.reconcile(id).catch(() => undefined); throw error; }
  }
  async persist(id: string, operation: ComputerCaptureOperation): Promise<void> {
    await operation.assertCurrent();
    const staged = await this.transaction(async env => {
      operation.signal.throwIfAborted();
      const capture = await env.uow.computerAutomation.get(id);
      if (capture?.kind !== "capture" || (capture.state.phase !== "staged" && capture.state.phase !== "stored" && capture.state.phase !== "ready")) return conflict();
      if (capture.state.phase !== "ready") await pending(env, capture.actionId, this.authority());
      return { capture, store: requireFileStore(env) };
    });
    if (staged.capture.state.phase === "ready") return;
    const state = staged.capture.state;
    if (state.phase !== "staged" && state.phase !== "stored") return conflict();
    const data = Buffer.from(state.dataBase64, "base64"); verifyComputerPng(data, staged.capture.candidate);
    const blob = await withTimeout(30, () => staged.store.put({ tenant: staged.capture.tenant, data, sha256: staged.capture.candidate.sha256, maxBytes: staged.capture.candidate.bytes }));
    if (blob.bytes !== data.byteLength || blob.sha256 !== staged.capture.candidate.sha256) refused("computer capture store metadata mismatch");
    await operation.assertCurrent();
    await this.transaction(async env => {
      operation.signal.throwIfAborted();
      if (requireFileStore(env) !== staged.store) return conflict();
      const current = await env.uow.computerAutomation.get(id);
      if (current?.kind !== "capture" || (current.state.phase !== "staged" && current.state.phase !== "stored" && current.state.phase !== "ready")) return conflict();
      if (current.state.phase === "ready") return;
      await pending(env, current.actionId, this.authority());
      await advanceComputerCapture(env, { captureId: id, event: { kind: "store", blobKey: blob.key } }, this.authority());
      await advanceComputerCapture(env, { captureId: id, event: { kind: "commit" } }, this.authority());
    });
  }
  /** Abandoned staging is collected only after the native buffer is released. Never retries a computer effect. */
  async reconcile(id: string): Promise<void> {
    const staged = await this.transaction(async env => {
      const capture = await env.uow.computerAutomation.get(id);
      if (capture?.kind !== "capture" || capture.nativeRelease !== "released" || capture.state.phase === "ready" || capture.state.phase === "cleaned" || capture.state.phase === "discarded" || capture.state.phase === "awaiting_bytes") return null;
      const action = await env.uow.computerAutomation.get(capture.actionId);
      if (action?.kind === "action" && action.state.phase === ComputerActionPhase.CapturePending && action.request.deadlineAt > env.clock.now().getTime() && await computerActionAuthorized(env, action, this.authority())) return null;
      return { capture, store: requireFileStore(env) };
    });
    if (!staged) return;
    let blobKey: string;
    if (staged.capture.state.phase === "staged") {
      const data = Buffer.from(staged.capture.state.dataBase64, "base64"); verifyComputerPng(data, staged.capture.candidate);
      blobKey = (await withTimeout(30, () => staged.store.put({ tenant: staged.capture.tenant, data, sha256: staged.capture.candidate.sha256, maxBytes: staged.capture.candidate.bytes }))).key;
    } else if (staged.capture.state.phase === "stored" || staged.capture.state.phase === "cleanup_pending") blobKey = staged.capture.state.blobKey;
    else return;
    await this.transaction(async env => {
      if (requireFileStore(env) !== staged.store) return conflict();
      const current = await env.uow.computerAutomation.get(id);
      if (current?.kind !== "capture" || current.nativeRelease !== "released" || current.state.phase === "ready") return conflict();
      if (current.state.phase !== "cleanup_pending") await advanceComputerCapture(env, { captureId: id, event: { kind: "abandon", blobKey } }, this.authority());
    });
    const report = await this.transaction(async env => {
      if (requireFileStore(env) !== staged.store) return conflict();
      return releaseFileBlobs(env, [{ tenant: staged.capture.tenant, sha256: staged.capture.candidate.sha256, storeKey: blobKey }]);
    });
    if (report.failed.length === 0) await this.transaction(env => advanceComputerCapture(env, { captureId: id, event: { kind: "clean" } }, this.authority()));
  }
}

/** The verified bytes of a ready capture of a session the caller can see. Used by the host port, which also checks the grant's consent. */
export async function readComputerCapture(env: SessionEnv, input: { caller: AiCaller; captureId: string }, scope: ComputerServiceAuthority): Promise<{ capture: ComputerCaptureRecord; data: Uint8Array }> {
  const capture = await getComputerRecord(env, { caller: input.caller, id: input.captureId }, scope);
  if (capture.kind !== "capture" || capture.state.phase !== "ready") throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "computer capture unavailable");
  const stream = await requireFileStore(env).get(capture.tenant, capture.state.blobKey);
  if (!stream) throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "computer capture bytes unavailable");
  const data = await readAutomationBytes(stream, capture.candidate.bytes, AbortSignal.timeout(30_000)); verifyComputerPng(data, capture.candidate);
  return { capture, data };
}
