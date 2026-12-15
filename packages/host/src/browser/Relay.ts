import type { BrowserControllerRelay, BrowserControllerReference, BrowserControllerOperation, BrowserControllerRequest, BrowserActionReceipt, BrowserCaptureRelease, BrowserPageRelease } from "@agent-harness/protocol/BrowserAutomation";
import { deferred, browserControllerIdentityMatches, BROWSER_CONTROLLER_LIMITS, withTimeout, type AiCaller } from "@agent-harness/core";
import { reconcileBrowserActions, browserCaptureId, BrowserCaptureService, claimBrowserAction, acceptBrowserReceipt, acceptBrowserPageRelease, authorizeBrowser, browserFixtureSession, defaultContentHash, type AutomationTransactions, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
import type { SecretPlaceholders } from "./Secrets";
import { OwnedBrowserFixtures, BROWSER_FIXTURE_LIMITS } from "./Fixtures";
/** Host-only relay. Native credentials stay in the API bridge; this owner receives detached controller references only. */
export class HostBrowserAutomationRelay implements BrowserControllerRelay {
  private binding: { phase: "active" | "closing"; reference: BrowserControllerReference } | null = null;
  /** Optional per-session placeholder store; when absent claim returns the stored request unchanged. */
  secrets?: SecretPlaceholders;
  private readonly fixtures: OwnedBrowserFixtures;
  private readonly captures: BrowserCaptureService;
  private readonly pages = new Map<string, BrowserControllerRequest["identity"]>();
  private readonly nativeCaptures = new Set<string>();
  private capturesDrained = deferred<void>();
  private pagesDrained = deferred<void>();
  private closingFixtures: Promise<void> = Promise.resolve();
  private readonly fixtureSetups = new Map<string, { hash: string; work: Promise<{ grant: Awaited<ReturnType<typeof authorizeBrowser>>; url: string }> }>();
  constructor(private readonly transaction: AutomationTransactions, private readonly tenant: () => string) {
    this.captures = new BrowserCaptureService(transaction, () => this.authority());
    this.pagesDrained.resolve();
    this.capturesDrained.resolve();
    this.fixtures = new OwnedBrowserFixtures({ tenant, sessionLive: (expectedTenant, sessionId, sessionBirth, authority) => this.transaction(async env => {
      const current = await env.uow.sessions.get(sessionId);
      if (this.binding?.phase === "closing" || expectedTenant !== this.tenant() || current === null || current.createdAt === null || current.tenant !== expectedTenant || defaultContentHash({ id: current.id, tenant: current.tenant, ownerId: current.ownerId, createdAt: current.createdAt.toISOString() }) !== sessionBirth) return false;
      if (authority === undefined) return true;
      return (await env.uow.browserAutomation.list("grant", sessionId, 20)).some(grant => grant.kind === "grant" && grant.tenant === expectedTenant && grant.state.phase === "approved" && grant.expiresAt > Date.now() && grant.navigation.kind === "owned_local_fixture" && defaultContentHash({ ...grant.navigation }) === defaultContentHash({ ...authority }));
    }) });
  }
  readonly bindController = (reference: BrowserControllerReference | null): void => {
    if (reference === null) {
      this.binding = null;
      this.closingFixtures = this.fixtures.closeInputs();
      void this.closingFixtures.catch(() => undefined); // settlement is retained and awaited by closeInputs/waitForCleanup
      return;
    }
    if ((this.pages.size > 0 || this.nativeCaptures.size > 0) && (this.binding?.reference.controllerInstanceId !== reference.controllerInstanceId || this.binding.reference.controllerEpoch !== reference.controllerEpoch)) throw new Error("native browser cleanup is unconfirmed; controller replacement refused");
    this.fixtures.reopen();
    this.binding = { phase: "active", reference: Object.freeze({ controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch }) };
  };
  readonly closeInputs = async (): Promise<void> => { if (this.binding !== null) this.binding = { ...this.binding, phase: "closing" }; this.closingFixtures = this.fixtures.closeInputs(); await this.closingFixtures; };
  authority(): BrowserServiceAuthority { return { tenant: this.tenant(), controller: this.binding?.phase === "active" ? this.binding.reference : null, cleanupController: this.binding?.reference ?? null, fixtureLive: (authority, sessionId) => this.fixtures.live(authority, sessionId) }; }
  readonly createOwnedFixture = (input: { caller: AiCaller; sessionId: string; requestId: string; html: string; screenshots: boolean; expiresAt: number }) => {
    const key = defaultContentHash({ tenant: this.tenant(), sessionId: input.sessionId, callerId: input.caller.id, callerKind: input.caller.kind, requestId: input.requestId });
    const hash = defaultContentHash({ html: input.html, screenshots: input.screenshots, expiresAt: input.expiresAt });
    const existing = this.fixtureSetups.get(key);
    if (existing) { if (existing.hash !== hash) return Promise.reject(new Error("fixture request changed")); return existing.work; }
    if (this.fixtureSetups.size >= BROWSER_FIXTURE_LIMITS.listeners) return Promise.reject(new Error("fixture setup quota exhausted"));
    const work = this.createFixture(input).finally(() => { if (this.fixtureSetups.get(key)?.work === work) this.fixtureSetups.delete(key); });
    this.fixtureSetups.set(key, { hash, work }); return work;
  };
  private async createFixture(input: { caller: AiCaller; sessionId: string; requestId: string; html: string; screenshots: boolean; expiresAt: number }) {
    const previous = await this.transaction(async env => ({ session: await browserFixtureSession(env, input, this.authority()), grant: await env.uow.browserAutomation.byRequest("grant", this.tenant(), input.sessionId, input.caller.id, input.requestId) }));
    if (previous.grant !== null) {
      if (previous.grant.kind !== "grant" || previous.grant.state.phase !== "approved" || previous.grant.navigation.kind !== "owned_local_fixture" || previous.grant.expiresAt !== input.expiresAt || previous.grant.screenshots !== input.screenshots) throw new Error("fixture request changed");
      const url = this.fixtures.existing(previous.grant.navigation, input.sessionId, input.html);
      if (url === null) throw new Error("prior fixture owner unavailable or content changed");
      return { grant: previous.grant, url };
    }
    const created = await this.fixtures.create({ sessionId: input.sessionId, sessionBirth: defaultContentHash({ id: previous.session.id, tenant: previous.session.tenant, ownerId: previous.session.ownerId, createdAt: previous.session.createdAt.toISOString() }), expiresAt: input.expiresAt, html: input.html });
    try { return { grant: await this.transaction(env => authorizeBrowser(env, { ...input, navigation: created.authority }, this.authority())), url: created.url }; }
    catch (error) { await this.fixtures.disable(created.authority.fixtureGrantId); throw error; }
  }
  cleanupStatus() { return { ...this.fixtures.status(), retainedNativePages: this.pages.size, retainedNativeCaptures: this.nativeCaptures.size }; }
  async waitForCleanup(signal: AbortSignal): Promise<void> {
    await withTimeout(30, async timeout => {
      const stop = AbortSignal.any([signal, timeout]); let abort!: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(stop.reason); stop.addEventListener("abort", abort, { once: true }); });
      try { stop.throwIfAborted(); await Promise.race([Promise.all([this.closingFixtures, this.pagesDrained.promise, this.capturesDrained.promise, this.fixtures.waitForCleanup(stop)]), cancelled]); stop.throwIfAborted(); }
      finally { stop.removeEventListener("abort", abort); }
    });
  }
  async reconcileFixtures(): Promise<void> {
    await this.fixtures.reconcile();
    const actions = await this.transaction(env => env.uow.browserAutomation.pendingActions(this.tenant(), 100));
    for (const sessionId of new Set(actions.map(action => action.sessionId))) await this.transaction(env => reconcileBrowserActions(env, sessionId, this.authority()));
    const captures = await this.transaction(env => env.uow.browserAutomation.pendingCaptures(this.tenant(), 16));
    for (const capture of captures) if (capture.tenant === this.tenant()) await this.captures.reconcile(capture.id);
  }
  private check(reference: BrowserControllerReference, operation: BrowserControllerOperation, cleanup = false) {
    operation.signal.throwIfAborted();
    if (this.binding?.reference.controllerInstanceId !== reference.controllerInstanceId || this.binding.reference.controllerEpoch !== reference.controllerEpoch || !cleanup && this.binding.phase !== "active") throw new Error("browser controller reference unavailable");
  }
  async claim(reference: BrowserControllerReference, actionId: string, operation: BrowserControllerOperation) {
    await operation.assertCurrent(); this.check(reference, operation);
    const result = await this.transaction(async env => { this.check(reference, operation); const request = await claimBrowserAction(env, actionId, reference, this.authority()); this.check(reference, operation); return request; });
    await operation.assertCurrent(); this.check(reference, operation);
    if (result !== null) {
      const prior = this.pages.get(result.cleanupOperationId);
      if (prior && !browserControllerIdentityMatches(prior, result.identity)) throw new Error("native page cleanup binding changed");
      if (!prior && this.pages.size >= BROWSER_CONTROLLER_LIMITS.visiblePages) throw new Error("retained native page quota exhausted");
      this.fixtures.retain(result);
      if (this.pages.size === 0) this.pagesDrained = deferred<void>();
      this.pages.set(result.cleanupOperationId, result.identity);
    }
    return result && this.secrets && result.action.kind === "type" ? { ...result, action: { ...result.action, text: this.secrets.resolve(result.action.text) } } : result;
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
    if (receipt.kind === "screenshot" && !this.nativeCaptures.has(receipt.actionId)) {
      const capture = await this.transaction(env => env.uow.browserAutomation.get(browserCaptureId(receipt.actionId)));
      if (capture?.kind === "capture" && capture.nativeRelease !== "released") {
        if (this.nativeCaptures.size === 0) this.capturesDrained = deferred<void>();
        this.nativeCaptures.add(receipt.actionId);
      }
    }
  }
  async capture(reference: BrowserControllerReference & { readonly actionId: string; readonly artifactId: string }, bytes: ReadableStream<Uint8Array>, operation: BrowserControllerOperation): Promise<void> {
    try { await this.captures.capture(reference, bytes, operation); }
    finally { if (!bytes.locked) await bytes.cancel().catch(() => undefined); }
  }
  async release(receipt: BrowserCaptureRelease, operation: BrowserControllerOperation): Promise<void> {
    await this.captures.release(receipt, operation);
    if (receipt.kind === "released") { this.nativeCaptures.delete(receipt.actionId); if (this.nativeCaptures.size === 0) this.capturesDrained.resolve(); }
  }
  async pageRelease(receipt: BrowserPageRelease, operation: BrowserControllerOperation): Promise<void> {
    await operation.assertCurrent(); this.check(receipt.identity, operation, true);
    await this.transaction(async env => {
      this.check(receipt.identity, operation, true);
      if (await acceptBrowserPageRelease(env, receipt, this.authority()) === null) throw new Error("browser page cleanup refused");
      this.check(receipt.identity, operation, true);
    });
    if (receipt.kind === "closed") {
      if (!(await this.fixtures.acknowledge(receipt))) throw new Error("fixture cleanup binding refused");
      const retained = this.pages.get(receipt.cleanupOperationId);
      if (retained && browserControllerIdentityMatches(retained, receipt.identity)) this.pages.delete(receipt.cleanupOperationId);
      if (this.pages.size === 0) this.pagesDrained.resolve();
    } else await this.fixtures.acknowledge(receipt);
  }
}
