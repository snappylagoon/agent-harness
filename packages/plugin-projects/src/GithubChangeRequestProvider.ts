import { ProviderId } from "@agent-harness/core";
import type { ChangeRequestProvider } from "./ChangeRequestProvider";
import { ForgeError, ForgeErrorCode } from "./ForgeAdapter";
import type { ForgeAdapter, ICreatePr, IMergePr, IPostComment, IPr, PrCurrent } from "./ForgeAdapter";
import { GITHUB_CAPABILITIES } from "./ProviderTypes";
import type { PrDetail, ProviderCapabilities, RepoRef } from "./ProviderTypes";

/** Rejects with the signal's reason as soon as it aborts; the underlying call is left to finish. */
export function abortable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work().then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Adapts the existing ForgeAdapter (gh CLI) to ChangeRequestProvider without changing it. */
export class GithubChangeRequestProvider implements ChangeRequestProvider {
  readonly id = ProviderId.Github;

  constructor(
    private readonly adapter: ForgeAdapter,
    readonly capabilities: ProviderCapabilities = GITHUB_CAPABILITIES,
  ) {}

  private dir(repo: RepoRef): string {
    return repo.dir ?? repo.repo;
  }

  current(repo: RepoRef, signal: AbortSignal): Promise<PrCurrent> {
    return abortable(signal, () => this.adapter.currentPr(this.dir(repo)));
  }

  detail(repo: RepoRef, number: number, signal: AbortSignal): Promise<PrDetail> {
    return abortable(signal, async () => {
      const dir = this.dir(repo);
      const [current, checks, threads] = await Promise.all([this.adapter.currentPr(dir), this.adapter.listChecks(dir, number), this.adapter.listComments(dir, number)]);
      if (current.status !== "ok" || current.pr.number !== number) throw new ForgeError(ForgeErrorCode.NotFound, `pull request ${String(number)} not found`);
      return { pr: current.pr, checks, threads, stack: null };
    });
  }

  create(repo: RepoRef, input: ICreatePr, signal: AbortSignal): Promise<IPr> {
    return abortable(signal, () => this.adapter.createPr(this.dir(repo), input));
  }

  updateBranch(repo: RepoRef, number: number, signal: AbortSignal): Promise<void> {
    return abortable(signal, () => this.adapter.updateBranch(this.dir(repo), number));
  }

  merge(repo: RepoRef, input: IMergePr, signal: AbortSignal): Promise<void> {
    return abortable(signal, () => this.adapter.mergePr(this.dir(repo), input));
  }

  postComment(repo: RepoRef, input: IPostComment, signal: AbortSignal): Promise<void> {
    return abortable(signal, () => this.adapter.postComment(this.dir(repo), input));
  }

  resolveThread(repo: RepoRef, threadId: string, resolved: boolean, signal: AbortSignal): Promise<void> {
    return abortable(signal, () => this.adapter.resolveThread(this.dir(repo), threadId, resolved));
  }
}
