import type { ComputerActionReceipt, ComputerControllerIdentity, ComputerControllerRequest, ComputerWindowIdentity } from "@agent-harness/core";
import { ComputerActionKind, ComputerReceiptKind, ComputerTargetPhase, deferred, withTimeout } from "@agent-harness/core";
import { acceptComputerReceipt, advanceComputerCapture, claimComputerAction, ComputerCaptureService, reconcileComputerActions, type AutomationTransactions, type ComputerServiceAuthority } from "@agent-harness/sessions/services";
import { computerCaptureId } from "@agent-harness/sessions";
import type { SecretPlaceholders } from "../browser/Secrets";

export type ComputerControllerReference = Pick<ComputerControllerIdentity, "controllerInstanceId" | "controllerEpoch">;
export interface ComputerControllerOperation { readonly signal: AbortSignal; assertCurrent(): Promise<void> }
export const COMPUTER_RELAY_LIMITS = { retainedTargets: 1 } as const;
export const COMPUTER_BIND_WAIT_MS = 5000;

export class HostComputerAutomationRelay {
  private binding: { phase: "active" | "closing"; reference: ComputerControllerReference } | null = null;
  secrets?: SecretPlaceholders;
  private readonly targets = new Map<string, ComputerControllerIdentity>();
  private readonly nativeCaptures = new Set<string>();
  private readonly windows = new Map<string, { readonly title: string; readonly processName: string; readonly identity?: ComputerWindowIdentity }>();
  private screenshots = false;
  private readonly captures: ComputerCaptureService;
  private readonly bindWaiters = new Set<() => void>();
  private targetsDrained = deferred<void>();
  private capturesDrained = deferred<void>();
  constructor(private readonly transaction: AutomationTransactions, private readonly tenant: () => string) {
    this.captures = new ComputerCaptureService(transaction, () => this.authority());
    this.targetsDrained.resolve();
    this.capturesDrained.resolve();
  }
  get screenshotsToModel(): boolean { return this.screenshots; }
  setScreenshotsToModel(enabled: boolean): void { this.screenshots = enabled; }
  resolveWindow(windowId: string): ComputerWindowIdentity | undefined {
    return this.authority().controller === null ? undefined : this.windows.get(windowId)?.identity;
  }
  describeWindow(windowId: string): { readonly title: string; readonly processName: string } | undefined {
    if (this.authority().controller === null) return undefined;
    const entry = this.windows.get(windowId);
    return entry === undefined ? undefined : { title: entry.title, processName: entry.processName };
  }
  readonly bindController = (reference: ComputerControllerReference | null): void => {
    if (reference === null) { this.binding = null; this.screenshots = false; this.windows.clear(); return; }
    if ((this.targets.size > 0 || this.nativeCaptures.size > 0) && (this.binding?.reference.controllerInstanceId !== reference.controllerInstanceId || this.binding.reference.controllerEpoch !== reference.controllerEpoch)) throw new Error("native computer cleanup is unconfirmed; controller replacement refused");
    if (this.binding?.reference.controllerInstanceId !== reference.controllerInstanceId || this.binding.reference.controllerEpoch !== reference.controllerEpoch) { this.screenshots = false; this.windows.clear(); }
    this.binding = { phase: "active", reference: Object.freeze({ controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch }) };
    for (const wake of [...this.bindWaiters]) wake();
  };
  readonly unbindController = (controllerInstanceId: string): boolean => {
    if (this.binding?.reference.controllerInstanceId !== controllerInstanceId) return false;
    this.bindController(null);
    return true;
  };
  waitForController(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.authority().controller !== null) return Promise.resolve(true);
    if (signal?.aborted === true || timeoutMs <= 0) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      const finish = (bound: boolean) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); this.bindWaiters.delete(wake); resolve(bound); };
      const wake = () => finish(this.authority().controller !== null);
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.bindWaiters.add(wake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  readonly closeInputs = async (): Promise<void> => { if (this.binding !== null) this.binding = { ...this.binding, phase: "closing" }; };
  authority(): ComputerServiceAuthority { return { tenant: this.tenant(), controller: this.binding?.phase === "active" ? this.binding.reference : null }; }
  cleanupStatus() { return { retainedNativeTargets: this.targets.size, retainedNativeCaptures: this.nativeCaptures.size }; }
  async waitForCleanup(signal: AbortSignal): Promise<void> {
    await withTimeout(30, async timeout => {
      const stop = AbortSignal.any([signal, timeout]); let abort!: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(stop.reason); stop.addEventListener("abort", abort, { once: true }); });
      try { stop.throwIfAborted(); await Promise.race([Promise.all([this.targetsDrained.promise, this.capturesDrained.promise]), cancelled]); stop.throwIfAborted(); }
      finally { stop.removeEventListener("abort", abort); }
    });
  }
  async reconcile(): Promise<void> {
    const actions = await this.transaction(env => env.uow.computerAutomation.pendingActions(this.tenant(), 100));
    for (const sessionId of new Set(actions.map(action => action.sessionId))) await this.transaction(env => reconcileComputerActions(env, sessionId, this.authority()));
    const captures = await this.transaction(env => env.uow.computerAutomation.pendingCaptures(this.tenant(), 16));
    for (const capture of captures) if (capture.tenant === this.tenant()) await this.captures.reconcile(capture.id);
    for (const targetId of [...this.targets.keys()]) {
      const record = await this.transaction(env => env.uow.computerAutomation.get(targetId));
      if (record?.kind !== "target" || record.state.phase === ComputerTargetPhase.Closed) this.releaseTarget(targetId);
    }
  }
  private check(reference: ComputerControllerReference, operation: ComputerControllerOperation, cleanup = false) {
    operation.signal.throwIfAborted();
    if (this.binding?.reference.controllerInstanceId !== reference.controllerInstanceId || this.binding.reference.controllerEpoch !== reference.controllerEpoch || !cleanup && this.binding.phase !== "active") throw new Error("computer controller reference unavailable");
  }
  async claim(reference: ComputerControllerReference, actionId: string, operation: ComputerControllerOperation): Promise<ComputerControllerRequest | null> {
    await operation.assertCurrent(); this.check(reference, operation);
    const result = await this.transaction(async env => { this.check(reference, operation); const request = await claimComputerAction(env, actionId, reference, this.authority()); this.check(reference, operation); return request; });
    await operation.assertCurrent(); this.check(reference, operation);
    if (result === null) return null;
    if (result.action.kind !== ComputerActionKind.Apps) {
      const targetId = result.identity.targetId;
      const prior = this.targets.get(targetId);
      if (prior === undefined && this.targets.size >= COMPUTER_RELAY_LIMITS.retainedTargets) {
        for (const heldId of [...this.targets.keys()]) {
          const record = await this.transaction(env => env.uow.computerAutomation.get(heldId));
          if (record?.kind !== "target" || record.state.phase === ComputerTargetPhase.Closed) this.releaseTarget(heldId);
        }
      }
      if (prior === undefined && this.targets.size >= COMPUTER_RELAY_LIMITS.retainedTargets) throw new Error("retained native target quota exhausted");
      if (this.targets.size === 0) this.targetsDrained = deferred<void>();
      this.targets.set(targetId, result.identity);
    }
    const action = result.action;
    return this.secrets && action.kind === ComputerActionKind.Type ? { ...result, action: { ...action, text: this.secrets.resolve(action.text) } } : result;
  }
  async receipt(receipt: ComputerActionReceipt, operation: ComputerControllerOperation): Promise<void> {
    await operation.assertCurrent(); this.check(receipt.identity, operation);
    let targetClosed = receipt.kind === ComputerReceiptKind.Closed;
    await this.transaction(async env => {
      this.check(receipt.identity, operation);
      const saved = await acceptComputerReceipt(env, receipt, this.authority());
      if (saved === null) {
        const prior = await env.uow.computerAutomation.get(receipt.actionId);
        const previous = prior?.kind === "action" && prior.tenant === this.tenant() && prior.state.phase !== "queued" && prior.state.phase !== "claimed" ? prior.state.receipt : null;
        if (previous === null || JSON.stringify(previous) !== JSON.stringify(receipt)) throw new Error("computer receipt refused");
      } else if (receipt.kind === ComputerReceiptKind.Refused && saved.targetId !== null) {
        const target = await env.uow.computerAutomation.get(saved.targetId);
        if (target?.kind === "target" && target.state.phase === ComputerTargetPhase.Closed) targetClosed = true;
      }
      this.check(receipt.identity, operation);
    });
    if (receipt.kind === ComputerReceiptKind.Apps) {
      this.windows.clear();
      for (const app of receipt.apps) {
        this.windows.set(app.windowId, {
          title: app.title,
          processName: app.processName,
          ...(app.processCreationTime === undefined ? {} : { identity: { windowId: app.windowId, processId: app.processId, processCreationTime: app.processCreationTime } }),
        });
      }
    }
    if (targetClosed) this.releaseTarget(receipt.identity.targetId);
    if (receipt.kind === ComputerReceiptKind.Screenshot && !this.nativeCaptures.has(receipt.actionId)) {
      const capture = await this.transaction(env => env.uow.computerAutomation.get(computerCaptureId(receipt.actionId)));
      if (capture?.kind === "capture" && capture.nativeRelease !== "released") {
        if (this.nativeCaptures.size === 0) this.capturesDrained = deferred<void>();
        this.nativeCaptures.add(receipt.actionId);
      }
    }
  }
  async capture(reference: ComputerControllerReference & { readonly actionId: string; readonly artifactId: string }, bytes: Uint8Array, operation: ComputerControllerOperation): Promise<void> {
    await operation.assertCurrent(); this.check(reference, operation);
    await this.captures.capture(reference, bytes, operation);
  }
  async release(receipt: ComputerControllerReference & { readonly actionId: string; readonly kind: "released" | "cleanup_unconfirmed" }, operation: ComputerControllerOperation): Promise<void> {
    await operation.assertCurrent(); this.check(receipt, operation, true);
    await this.transaction(env => advanceComputerCapture(env, { captureId: computerCaptureId(receipt.actionId), nativeRelease: receipt.kind }, this.authority()));
    if (receipt.kind === "released") { this.nativeCaptures.delete(receipt.actionId); if (this.nativeCaptures.size === 0) this.capturesDrained.resolve(); }
  }
  releaseTarget(targetId: string): void {
    if (this.targets.delete(targetId) && this.targets.size === 0) this.targetsDrained.resolve();
  }
}
