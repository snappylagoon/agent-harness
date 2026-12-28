import type { ProviderId } from "@agent-harness/core";
import { type Cached, ForgeCache, ForgeTtl, KeyKind, type RateLimitInfo, forgeKey } from "./ForgeCache";
import { GitPriority } from "./GitScheduler";
import type { IssueTracker } from "./IssueTracker";
import type { CommentPage, IssueDetail, IssueListResult, IssueQuery, IssueRef, ProviderCapabilities, TrackerSource } from "./ProviderTypes";
import type { IForgeReadOpts } from "./CachedChangeRequestProvider";

export interface ICachedIssueTrackerOptions {
  /** Reads rate-limit info from an inner result, when the inner tracker carries it. */
  readonly rateLimit?: (result: unknown) => RateLimitInfo | undefined;
}

/** Wraps an issue tracker: every read goes through a ForgeCache. The tracker is read-only, so nothing invalidates. */
export class CachedIssueTracker implements IssueTracker {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;

  constructor(
    private readonly inner: IssueTracker,
    private readonly cache: ForgeCache,
    private readonly options: ICachedIssueTrackerOptions = {},
  ) {
    this.id = inner.id;
    this.capabilities = inner.capabilities;
  }

  async list(source: TrackerSource, query: IssueQuery, signal: AbortSignal, opts?: IForgeReadOpts): Promise<IssueListResult> {
    return (await this.listCached(source, query, signal, opts)).value;
  }

  listCached(source: TrackerSource, query: IssueQuery, signal: AbortSignal, opts?: IForgeReadOpts): Promise<Cached<IssueListResult>> {
    const key = forgeKey(this.id, source.host, source.project, KeyKind.IssueList, JSON.stringify(query));
    return this.read(key, ForgeTtl.issueList, (s) => this.inner.list(source, query, s), signal, opts);
  }

  async get(source: TrackerSource, ref: IssueRef, signal: AbortSignal, opts?: IForgeReadOpts): Promise<IssueDetail> {
    return (await this.getCached(source, ref, signal, opts)).value;
  }

  getCached(source: TrackerSource, ref: IssueRef, signal: AbortSignal, opts?: IForgeReadOpts): Promise<Cached<IssueDetail>> {
    const key = forgeKey(this.id, source.host, source.project, KeyKind.Issue, ref.id);
    return this.read(key, ForgeTtl.issueDetail, (s) => this.inner.get(source, ref, s), signal, opts);
  }

  async comments(source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal, opts?: IForgeReadOpts): Promise<CommentPage> {
    return (await this.commentsCached(source, ref, cursor, signal, opts)).value;
  }

  commentsCached(source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal, opts?: IForgeReadOpts): Promise<Cached<CommentPage>> {
    const key = forgeKey(this.id, source.host, source.project, KeyKind.IssueComments, `${ref.id}|${cursor ?? ""}`);
    return this.read(key, ForgeTtl.issueDetail, (s) => this.inner.comments(source, ref, cursor, s), signal, opts);
  }

  private read<T>(key: string, ttlMs: number, fetch: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, opts: IForgeReadOpts | undefined): Promise<Cached<T>> {
    const hook = this.options.rateLimit;
    const fetcher = async (s: AbortSignal): Promise<T> => {
      const value = await fetch(s);
      const info = hook?.(value);
      if (info !== undefined) this.cache.noteRateLimit(info);
      return value;
    };
    return this.cache.read(key, fetcher, { force: opts?.force, priority: opts?.priority ?? GitPriority.Normal, ttlMs, signal });
  }
}
