import type { BrowserControllerRelay, BrowserControllerReference, BrowserControllerOperation, BrowserActionReceipt, BrowserCaptureRelease } from "@agent-harness/protocol/BrowserAutomation";
import { claimBrowserAction, acceptBrowserReceipt, defaultContentHash, type AutomationTransactions, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
/** Host-only relay. Native credentials stay in the API bridge; this owner receives detached controller references only. */
export class HostBrowserAutomationRelay implements BrowserControllerRelay {
  private reference: BrowserControllerReference | null = null;
  constructor(private readonly transaction: AutomationTransactions, private readonly tenant: () => string) {}
  readonly bindController = (reference: BrowserControllerReference | null): void => { this.reference = reference === null ? null : Object.freeze({ controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch }); };
  authority(): BrowserServiceAuthority { return { tenant: this.tenant(), controller: this.reference, fixtureLive: () => false }; }
  private check(reference: BrowserControllerReference, operation: BrowserControllerOperation) {
    operation.signal.throwIfAborted();
    if (this.reference?.controllerInstanceId !== reference.controllerInstanceId || this.reference.controllerEpoch !== reference.controllerEpoch) throw new Error("browser controller reference unavailable");
  }
  async claim(reference: BrowserControllerReference, actionId: string, operation: BrowserControllerOperation) {
    await operation.assertCurrent(); this.check(reference, operation);
    const result = await this.transaction(async env => { this.check(reference, operation); const request = await claimBrowserAction(env, actionId, reference, this.authority()); this.check(reference, operation); return request; });
    await operation.assertCurrent(); this.check(reference, operation); return result;
  }
  async receipt(receipt: BrowserActionReceipt, operation: BrowserControllerOperation): Promise<void> {
    await operation.assertCurrent(); this.check(receipt.identity, operation);
    await this.transaction(async env => {
      this.check(receipt.identity, operation);
      const saved = await acceptBrowserReceipt(env, receipt, this.authority());
      if (saved === null) {
        const prior = await env.uow.browserAutomation.get(receipt.actionId);
        const previous = prior?.kind === "action" && prior.tenant === this.tenant() && (prior.state.phase === "terminal" || prior.state.phase === "capture_pending") ? prior.state.receipt : null;
        if (previous === null || defaultContentHash(previous) !== defaultContentHash(receipt)) throw new Error("browser receipt refused");
      }
      this.check(receipt.identity, operation);
    });
  }
  async capture(_reference: BrowserControllerReference & { readonly actionId: string; readonly artifactId: string }, bytes: ReadableStream<Uint8Array>, _operation: BrowserControllerOperation): Promise<void> {
    await bytes.cancel().catch(() => undefined);
    throw new Error("browser capture persistence unavailable");
  }
  async release(_receipt: BrowserCaptureRelease, _operation: BrowserControllerOperation): Promise<void> { throw new Error("browser capture persistence unavailable"); }
}
