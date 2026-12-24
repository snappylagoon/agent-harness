import type { ProviderId } from "@agent-harness/core";
import type { ChangeRequestProvider } from "./ChangeRequestProvider";
import type { ICreatePr, IMergePr, IPostComment, IPr, PrCurrent } from "./ForgeAdapter";
import { type Cached, ForgeCache, ForgeTtl, KeyKind, type RateLimitInfo, forgeKey, forgePrefix } from "./ForgeCache";
import { GitPriority } from "./GitScheduler";
import type { PrDetail, ProviderCapabilities, RepoRef } from "./ProviderTypes";

export interface IForgeReadOpts {
  readonly force?: boolean;
  readonly priority?: GitPriority;
}

export interface ICachedChangeRequestOptions {
  /** Reads rate-limit info from an inner result, when the inner provider carries it. */
  readonly rateLimit?: (result: unknown) => RateLimitInfo | undefined;
}

/** Wraps a change-request provider: reads go through a ForgeCache, writes call the inner provider and then invalidate. */
export class CachedChangeRequestProvider implements ChangeRequestProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;

  constructor(
    private readonly inner: ChangeRequestProvider,
    private readonly cache: ForgeCache,
    private readonly options: ICachedChangeRequestOptions = {},
  ) {
    this.id = inner.id;
    this.capabilities = inner.capabilities;
  }

  async current(repo: RepoRef, signal: AbortSignal, opts?: IForgeReadOpts): Promise<PrCurrent> {
    return (await this.currentCached(repo, signal, opts)).value;
  }

  currentCached(repo: RepoRef, signal: AbortSignal, opts?: IForgeReadOpts): Promise<Cached<PrCurrent>> {
    return this.read(forgeKey(this.id, repo.host, repo.repo, KeyKind.PrCurrent, repo.dir ?? ""), (s) => this.inner.current(repo, s), signal, opts);
  }

  async detail(repo: RepoRef, number: number, signal: AbortSignal, opts?: IForgeReadOpts): Promise<PrDetail> {
    return (await this.detailCached(repo, number, signal, opts)).value;
  }

  detailCached(repo: RepoRef, number: number, signal: AbortSignal, opts?: IForgeReadOpts): Promise<Cached<PrDetail>> {
    return this.read(forgeKey(this.id, repo.host, repo.repo, KeyKind.PrDetail, String(number)), (s) => this.inner.detail(repo, number, s), signal, opts);
  }

  create(repo: RepoRef, input: ICreatePr, signal: AbortSignal): Promise<IPr> {
    return this.write(repo, () => this.inner.create(repo, input, signal));
  }

  updateBranch(repo: RepoRef, number: number, signal: AbortSignal): Promise<void> {
    return this.write(repo, () => this.inner.updateBranch(repo, number, signal));
  }

  merge(repo: RepoRef, input: IMergePr, signal: AbortSignal): Promise<void> {
    return this.write(repo, () => this.inner.merge(repo, input, signal));
  }

  postComment(repo: RepoRef, input: IPostComment, signal: AbortSignal): Promise<void> {
    return this.write(repo, () => this.inner.postComment(repo, input, signal));
  }

  resolveThread(repo: RepoRef, threadId: string, resolved: boolean, signal: AbortSignal): Promise<void> {
    return this.write(repo, () => this.inner.resolveThread(repo, threadId, resolved, signal));
  }

  private read<T>(key: string, fetch: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, opts: IForgeReadOpts | undefined): Promise<Cached<T>> {
    const hook = this.options.rateLimit;
    const fetcher = async (s: AbortSignal): Promise<T> => {
      const value = await fetch(s);
      const info = hook?.(value);
      if (info !== undefined) this.cache.noteRateLimit(info);
      return value;
    };
    return this.cache.read(key, fetcher, { force: opts?.force, priority: opts?.priority ?? GitPriority.Normal, ttlMs: ForgeTtl.detail, signal });
  }

  /** The write runs first. The PR items of the repo are dropped after it, also when it failed half way. */
  private async write<T>(repo: RepoRef, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } finally {
      this.cache.invalidate(forgePrefix(this.id, repo.host, repo.repo, "pr."));
    }
  }
}
