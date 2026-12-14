import { createHash } from "node:crypto";
import { deferred, newId, withTimeout, browserControllerIdentityMatches, BROWSER_CONTROLLER_LIMITS } from "@agent-harness/core";
import type { BrowserControllerRequest, BrowserPageRelease, BrowserControllerIdentity, BrowserFixtureCleanupReference, BrowserNavigationAuthority } from "@agent-harness/core";
import type { Server } from "bun";
import { defaultContentHash } from "@agent-harness/sessions/services";

type FixtureAuthority = Extract<BrowserNavigationAuthority, { kind: "owned_local_fixture" }>;
type Binding = { identity: BrowserControllerIdentity; cleanupOperationId: string; fixture: BrowserFixtureCleanupReference };
type Lease = {
  authority: FixtureAuthority; tenant: string; sessionId: string; sessionBirth: string; htmlHash: string;
  server: Server<undefined>; phase: "active" | "disabled"; bindings: Map<string, Binding>;
};
export const BROWSER_FIXTURE_LIMITS = { listeners: 8, pagesPerListener: 8, htmlBytes: 128 * 1024, retiredReceipts: 256 } as const;
const bindingHash = (binding: Binding): string => defaultContentHash({ identity: { ...binding.identity }, cleanupOperationId: binding.cleanupOperationId, fixture: { ...binding.fixture } });

/** Host-created listeners only. Revocation disables content; it never frees a port still retained by an owned native page. */
export class OwnedBrowserFixtures {
  private readonly leases = new Map<string, Lease>();
  private readonly retired = new Map<string, string>();
  private generation = 0;
  private admission: "open" | "closing" = "open";
  private drained = deferred<void>();
  constructor(private readonly options: {
    readonly tenant: () => string;
    readonly sessionLive: (tenant: string, sessionId: string, sessionBirth: string, authority?: FixtureAuthority) => Promise<boolean>;
    readonly now?: () => number;
  }) { this.drained.resolve(); }
  private now(): number { return this.options.now?.() ?? Date.now(); }
  existing(authority: FixtureAuthority, sessionId: string, html: string): string | null {
    const lease = this.leases.get(authority.fixtureGrantId);
    return lease && this.live(authority, sessionId) && lease.htmlHash === createHash("sha256").update(html).digest("hex") ? `${authority.origin}/fixture/${authority.fixtureGrantId}` : null;
  }
  async create(input: { sessionId: string; sessionBirth: string; expiresAt: number; html: string; port?: number }): Promise<{ authority: FixtureAuthority; url: string }> {
    await this.reconcile();
    if (this.admission !== "open") throw new Error("fixture input admission is closed");
    if (this.leases.size >= BROWSER_FIXTURE_LIMITS.listeners) throw new Error("retained fixture listener quota exhausted");
    if (!input.html.isWellFormed() || Buffer.byteLength(input.html) > BROWSER_FIXTURE_LIMITS.htmlBytes || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.now() || input.expiresAt > this.now() + BROWSER_CONTROLLER_LIMITS.leaseDurationMs || input.port !== undefined && (!Number.isSafeInteger(input.port) || input.port < 1024 || input.port > 65535)) throw new Error("invalid owned fixture");
    const tenant = this.options.tenant();
    if (!(await this.options.sessionLive(tenant, input.sessionId, input.sessionBirth))) throw new Error("fixture session unavailable");
    // Recheck after the only asynchronous preparation, before acquiring the real listener.
    if (this.admission !== "open" || this.leases.size >= BROWSER_FIXTURE_LIMITS.listeners || tenant !== this.options.tenant()) throw new Error("fixture owner changed or quota exhausted");
    const fixtureGrantId = newId(), listenerIdentity = newId(), listenerGeneration = ++this.generation;
    const route = `/fixture/${fixtureGrantId}`;
    const data = new TextEncoder().encode(input.html);
    let lease: Lease;
    const server = Bun.serve({ hostname: "127.0.0.1", port: input.port ?? 0, maxRequestBodySize: 1, fetch: async request => {
      if (!lease || lease.phase !== "active" || lease.authority.expiresAt <= this.now() || lease.tenant !== this.options.tenant()) return new Response(null, { status: 410 });
      const current = await withTimeout(2, () => this.options.sessionLive(lease.tenant, lease.sessionId, lease.sessionBirth, lease.authority)).catch(() => false);
      if (!current) { lease.phase = "disabled"; return new Response(null, { status: 410 }); }
      const url = new URL(request.url);
      if (request.method !== "GET" || request.headers.has("upgrade") || url.origin !== lease.authority.origin || url.pathname !== route || url.search !== "") return new Response(null, { status: 404 });
      if (lease.phase !== "active" || lease.authority.expiresAt <= this.now() || lease.tenant !== this.options.tenant()) return new Response(null, { status: 410 });
      return new Response(data.slice(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } });
    } });
    const authority: FixtureAuthority = Object.freeze({ kind: "owned_local_fixture", fixtureGrantId, listenerIdentity, listenerGeneration, origin: server.url.origin, expiresAt: input.expiresAt });
    lease = { authority, tenant, sessionId: input.sessionId, sessionBirth: input.sessionBirth, htmlHash: createHash("sha256").update(data).digest("hex"), server, phase: "active", bindings: new Map() };
    if (this.leases.size === 0) this.drained = deferred<void>();
    this.leases.set(fixtureGrantId, lease);
    return { authority, url: new URL(route, server.url).href };
  }
  live(authority: FixtureAuthority, sessionId: string): boolean {
    const lease = this.leases.get(authority.fixtureGrantId);
    return !!lease && lease.phase === "active" && lease.tenant === this.options.tenant() && lease.sessionId === sessionId && lease.authority.listenerIdentity === authority.listenerIdentity && lease.authority.listenerGeneration === authority.listenerGeneration && lease.authority.origin === authority.origin && lease.authority.expiresAt === authority.expiresAt && authority.expiresAt > this.now();
  }
  retain(request: BrowserControllerRequest): void {
    const navigation = request.authority.navigation;
    if (navigation.kind !== "owned_local_fixture") return;
    const lease = this.leases.get(navigation.fixtureGrantId);
    if (!lease || !this.live(navigation, request.identity.sessionId)) throw new Error("fixture listener is no longer live");
    const fixture = { fixtureGrantId: navigation.fixtureGrantId, listenerIdentity: navigation.listenerIdentity, listenerGeneration: navigation.listenerGeneration };
    const binding: Binding = { identity: { ...request.identity }, cleanupOperationId: request.cleanupOperationId, fixture };
    const prior = lease.bindings.get(request.cleanupOperationId);
    if (prior) { if (bindingHash(prior) !== bindingHash(binding)) throw new Error("fixture cleanup binding changed"); return; }
    if (lease.bindings.size >= BROWSER_FIXTURE_LIMITS.pagesPerListener) throw new Error("retained fixture page quota exhausted");
    lease.bindings.set(request.cleanupOperationId, binding);
  }
  async disable(fixtureGrantId: string): Promise<void> {
    const lease = this.leases.get(fixtureGrantId);
    if (!lease) return;
    lease.phase = "disabled";
    await this.closeIfReleased(lease);
  }
  async disableAll(): Promise<void> { await Promise.all([...this.leases.keys()].map(id => this.disable(id))); }
  async closeInputs(): Promise<void> { this.admission = "closing"; await this.disableAll(); }
  reopen(): void {
    if (this.admission === "open") return;
    if (this.leases.size !== 0) throw new Error("retained fixture cleanup is unconfirmed");
    this.admission = "open";
  }
  async reconcile(): Promise<void> {
    for (const lease of [...this.leases.values()]) {
      if (lease.phase === "disabled" || lease.authority.expiresAt <= this.now() || lease.tenant !== this.options.tenant() || !(await withTimeout(2, () => this.options.sessionLive(lease.tenant, lease.sessionId, lease.sessionBirth, lease.authority)).catch(() => false))) await this.disable(lease.authority.fixtureGrantId);
    }
  }
  async acknowledge(receipt: BrowserPageRelease): Promise<boolean> {
    if (receipt.fixture === null) return true;
    const binding: Binding = { identity: { ...receipt.identity }, cleanupOperationId: receipt.cleanupOperationId, fixture: { ...receipt.fixture } };
    const hash = bindingHash(binding);
    if (this.retired.get(receipt.cleanupOperationId) === hash) return true;
    const lease = this.leases.get(receipt.fixture.fixtureGrantId);
    const retained = lease?.bindings.get(receipt.cleanupOperationId);
    if (!lease || !retained || !browserControllerIdentityMatches(retained.identity, receipt.identity) || bindingHash(retained) !== hash) return false;
    if (receipt.kind !== "closed") return true;
    lease.bindings.delete(receipt.cleanupOperationId);
    this.retired.set(receipt.cleanupOperationId, hash);
    if (this.retired.size > BROWSER_FIXTURE_LIMITS.retiredReceipts) this.retired.delete(this.retired.keys().next().value!);
    if (lease.authority.expiresAt <= this.now()) lease.phase = "disabled";
    await this.closeIfReleased(lease);
    return true;
  }
  private async closeIfReleased(lease: Lease): Promise<void> {
    if (lease.phase !== "disabled" || lease.bindings.size !== 0 || this.leases.get(lease.authority.fixtureGrantId) !== lease) return;
    await lease.server.stop(true);
    if (this.leases.get(lease.authority.fixtureGrantId) === lease) this.leases.delete(lease.authority.fixtureGrantId);
    if (this.leases.size === 0) this.drained.resolve();
  }
  status() { return { retainedListeners: this.leases.size, retainedPages: [...this.leases.values()].reduce((sum, lease) => sum + lease.bindings.size, 0) }; }
  async waitForCleanup(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason ?? new Error("fixture cleanup unconfirmed")); signal.addEventListener("abort", abort, { once: true }); });
    try { await Promise.race([this.drained.promise, cancelled]); signal.throwIfAborted(); }
    finally { signal.removeEventListener("abort", abort); }
  }
}
