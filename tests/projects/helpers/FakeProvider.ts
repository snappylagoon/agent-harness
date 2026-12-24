import { ProviderId } from "@agent-harness/core";
import type { ChangeRequestProvider } from "@agent-harness/plugin-projects/ChangeRequestProvider";
import { ForgeError, ForgeErrorCode, PrMergeMethod, PrMergeState, PrMergeable, PrState } from "@agent-harness/plugin-projects/ForgeAdapter";
import type { ICreatePr, IMergePr, IPostComment, IPr, PrCurrent } from "@agent-harness/plugin-projects/ForgeAdapter";
import type { IssueTracker } from "@agent-harness/plugin-projects/IssueTracker";
import { IssueState } from "@agent-harness/plugin-projects/ProviderTypes";
import type { CommentPage, IssueComment, IssueDetail, IssueListResult, IssueQuery, IssueRef, PrDetail, ProviderCapabilities, RepoRef, TrackerSource } from "@agent-harness/plugin-projects/ProviderTypes";

export const FAKE_CAPABILITIES: ProviderCapabilities = {
  checks: false,
  reviewThreads: false,
  stack: false,
  resolveThread: false,
  issueSearch: true,
  issueComment: false,
  issueTransition: false,
  labels: true,
  milestones: false,
};

export const FAKE_PR: IPr = {
  number: 1,
  title: "Fake change",
  url: "https://fake.example/pr/1",
  state: PrState.Open,
  author: "ada",
  headRef: "feature",
  baseRef: "main",
  updatedAt: "2026-01-01T00:00:00Z",
  linkedIssues: [],
  mergeable: PrMergeable.Mergeable,
  mergeStateStatus: PrMergeState.Clean,
  reviewDecision: null,
  counts: { passing: 0, failing: 0, pending: 0, unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 },
};

function guard(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason;
}

/** In-memory provider with reduced capabilities. It implements both interfaces and honors the AbortSignal. */
export class FakeProvider implements ChangeRequestProvider, IssueTracker {
  readonly capabilities = FAKE_CAPABILITIES;
  readonly issues: IssueDetail[];
  readonly commentsByKey = new Map<string, IssueComment[]>();
  unavailable = false;

  constructor(
    readonly id: ProviderId = ProviderId.Linear,
    issueCount = 5,
  ) {
    this.issues = Array.from({ length: issueCount }, (_, i) => this.issue(i + 1));
    for (const issue of this.issues) this.commentsByKey.set(issue.ref.key, Array.from({ length: 3 }, (__, n) => ({ id: `c${String(n)}`, author: n === 2 ? "ci[bot]" : "ada", isBot: n === 2, body: `comment ${String(n)}`, createdAt: "2026-01-01T00:00:00Z" })));
  }

  private issue(n: number): IssueDetail {
    return {
      ref: { provider: this.id, id: `id-${String(n)}`, key: `FAKE-${String(n)}` },
      title: `Issue ${String(n)}`,
      url: `https://fake.example/issues/${String(n)}`,
      state: n % 2 === 0 ? IssueState.Closed : IssueState.Open,
      author: "ada",
      assignees: [],
      labels: [],
      commentCount: 3,
      updatedAt: "2026-01-01T00:00:00Z",
      body: `Body ${String(n)}`,
      createdAt: "2026-01-01T00:00:00Z",
    };
  }

  async current(_repo: RepoRef, signal: AbortSignal): Promise<PrCurrent> {
    guard(signal);
    return this.unavailable ? { status: "unavailable", reason: "no_remote", detail: "fake" } : { status: "ok", pr: FAKE_PR };
  }

  async detail(_repo: RepoRef, number: number, signal: AbortSignal): Promise<PrDetail> {
    guard(signal);
    if (number !== FAKE_PR.number) throw new ForgeError(ForgeErrorCode.NotFound, `pull request ${String(number)} not found`);
    return { pr: FAKE_PR, checks: [], threads: [], stack: null };
  }

  async create(_repo: RepoRef, input: ICreatePr, signal: AbortSignal): Promise<IPr> {
    guard(signal);
    return { ...FAKE_PR, title: input.title };
  }

  async updateBranch(_repo: RepoRef, _number: number, signal: AbortSignal): Promise<void> {
    guard(signal);
  }

  async merge(_repo: RepoRef, input: IMergePr, signal: AbortSignal): Promise<void> {
    guard(signal);
    if (input.method !== PrMergeMethod.Merge && input.method !== PrMergeMethod.Squash && input.method !== PrMergeMethod.Rebase) throw new ForgeError(ForgeErrorCode.BadOutput, "bad method");
  }

  async postComment(_repo: RepoRef, _input: IPostComment, signal: AbortSignal): Promise<void> {
    guard(signal);
  }

  async resolveThread(_repo: RepoRef, _threadId: string, _resolved: boolean, signal: AbortSignal): Promise<void> {
    guard(signal);
  }

  async list(_source: TrackerSource, query: IssueQuery, signal: AbortSignal): Promise<IssueListResult> {
    guard(signal);
    if (this.unavailable) return { status: "unavailable", reason: "auth_required", detail: "fake" };
    const matching = this.issues.filter((i) => (query.state === undefined || query.state === IssueState.All || i.state === query.state) && (query.text === undefined || i.title.includes(query.text)));
    const start = query.cursor === undefined ? 0 : Number(query.cursor);
    const items = matching.slice(start, start + query.limit);
    const next = start + query.limit;
    return { status: "ok", page: { items, total: matching.length, ...(next < matching.length ? { nextCursor: String(next) } : {}) } };
  }

  async get(_source: TrackerSource, ref: IssueRef, signal: AbortSignal): Promise<IssueDetail> {
    guard(signal);
    const found = this.issues.find((i) => i.ref.key === ref.key);
    if (!found) throw new ForgeError(ForgeErrorCode.NotFound, `issue ${ref.key} not found`);
    return found;
  }

  async comments(_source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal): Promise<CommentPage> {
    guard(signal);
    const all = this.commentsByKey.get(ref.key);
    if (!all) throw new ForgeError(ForgeErrorCode.NotFound, `issue ${ref.key} not found`);
    const start = cursor === undefined ? 0 : Number(cursor);
    const items = all.slice(start, start + 2);
    return { items, ...(start + 2 < all.length ? { nextCursor: String(start + 2) } : {}) };
  }
}
