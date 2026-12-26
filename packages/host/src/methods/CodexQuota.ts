import { resolve } from "node:path";
import { deferred, type Deferred } from "@agent-harness/core";
import { codexRuntime, probeCodexQuota, type CodexAccountUsage, type CodexQuotaObserver, type CodexRuntime } from "@agent-harness/harnesses";
import { AccountUsageKind, UsageAccountId, type AccountUsageRow } from "@agent-harness/protocol";

const account = { id: UsageAccountId.Codex, name: "Codex" } as const;
const signedOut = "Sign in to a ChatGPT account under Settings > Harnesses.";
const noWindows = "This account did not report subscription windows.";
const probeFailed = "Could not read Codex limits. Check the CLI login and try Refresh.";
const scopeOf = (runtime: CodexRuntime) => JSON.stringify([runtime.command, resolve(runtime.env.CODEX_HOME ?? ".")]);

type Snapshot = { readonly row: AccountUsageRow; readonly expiresAt: number };

export class CodexQuotaState {
  #identity: { readonly account: string | null } = { account: null };
  #snapshot: Snapshot | undefined;
  #request: Deferred | undefined;
  // A changed scope retires its connections. A live reading supersedes older probes in that scope.
  #revision = 0;
  #scope: string | undefined;

  constructor(
    private readonly runtime = codexRuntime,
    private readonly probe = probeCodexQuota,
    private readonly now = Date.now,
    private readonly changed: () => void = () => undefined,
  ) {}

  observe: CodexQuotaObserver = (runtime, identity) => {
    if (runtime.command === null || scopeOf(runtime) !== scopeOf(this.#selectedRuntime())) return;
    if (identity === null) {
      this.#revision++;
      this.#select(null);
      const last = this.#snapshot?.row;
      this.#store(this.#unavailable(signedOut));
      this.#releaseReaders();
      if (last?.state !== AccountUsageKind.Unavailable || last.reason !== signedOut) this.changed();
      return;
    }
    const hadSnapshot = this.#snapshot !== undefined;
    if (this.#select(identity)) {
      this.#revision++;
      if (hadSnapshot) this.changed();
    }
    const owner = this.#identity;
    return usage => {
      if (this.#identity !== owner || usage.windows.length === 0) return;
      this.#revision++;
      const last = this.#snapshot?.row;
      this.#store(this.#limits(usage));
      this.#releaseReaders();
      if (last?.state !== AccountUsageKind.Limits || last.stale || last.plan !== usage.plan || JSON.stringify(last.windows) !== JSON.stringify(usage.windows)) this.changed();
    };
  };

  current(): AccountUsageRow {
    return this.#snapshot?.row ?? this.#unavailable(noWindows);
  }

  read(refresh: boolean): Promise<void> {
    const runtime = this.#selectedRuntime();
    if (!refresh && this.#snapshot !== undefined && this.#snapshot.expiresAt > this.now()) return Promise.resolve();
    if (this.#request !== undefined) return this.#request.promise;
    const request = deferred();
    this.#request = request;
    void this.#refresh(runtime, this.#revision).finally(() => {
      if (this.#request === request) this.#releaseReaders();
    });
    return request.promise;
  }

  #releaseReaders(): void {
    const request = this.#request;
    this.#request = undefined;
    request?.resolve();
  }

  #selectedRuntime(): CodexRuntime {
    const runtime = this.runtime();
    const scope = scopeOf(runtime);
    if (this.#scope !== scope) {
      this.#scope = scope;
      this.#identity = { account: null };
      this.#snapshot = undefined;
      this.#revision++;
      this.#releaseReaders();
    }
    return runtime;
  }

  async #refresh(runtime: CodexRuntime, revision: number): Promise<void> {
    try {
      const result = await this.probe(runtime);
      if (revision !== this.#revision) return;
      this.#select(result?.account ?? null);
      if (result === null) this.#store(this.#unavailable(signedOut));
      else if (result.usage === null) this.#fail(probeFailed);
      else if (result.usage.windows.length === 0) this.#fail(noWindows);
      else this.#store(this.#limits(result.usage));
    } catch {
      if (revision === this.#revision) this.#fail(probeFailed);
    }
  }

  #select(identity: string | null): boolean {
    if (this.#identity.account === identity) return false;
    this.#identity = { account: identity };
    this.#snapshot = undefined;
    return true;
  }

  #fail(reason: string): void {
    const last = this.#snapshot?.row;
    this.#store(last?.state === AccountUsageKind.Limits ? { ...last, stale: true } : this.#unavailable(reason));
  }

  #store(row: AccountUsageRow): void {
    this.#snapshot = { row, expiresAt: this.now() + 60_000 };
  }

  #unavailable(reason: string): AccountUsageRow {
    return { ...account, checkedAt: new Date(this.now()).toISOString(), state: AccountUsageKind.Unavailable, reason };
  }

  #limits(usage: CodexAccountUsage): AccountUsageRow {
    return { ...account, checkedAt: new Date(this.now()).toISOString(), state: AccountUsageKind.Limits, ...usage };
  }
}
