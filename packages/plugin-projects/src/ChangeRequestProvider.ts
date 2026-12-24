import type { ProviderId } from "@agent-harness/core";
import type { ICreatePr, IMergePr, IPostComment, IPr, PrCurrent } from "./ForgeAdapter";
import type { PrDetail, ProviderCapabilities, RepoRef } from "./ProviderTypes";

/** Pull or merge requests on one provider. Every call takes an AbortSignal. `current` reports "unavailable" as a value. */
export interface ChangeRequestProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  current(repo: RepoRef, signal: AbortSignal): Promise<PrCurrent>;
  detail(repo: RepoRef, number: number, signal: AbortSignal): Promise<PrDetail>;
  create(repo: RepoRef, input: ICreatePr, signal: AbortSignal): Promise<IPr>;
  updateBranch(repo: RepoRef, number: number, signal: AbortSignal): Promise<void>;
  merge(repo: RepoRef, input: IMergePr, signal: AbortSignal): Promise<void>;
  postComment(repo: RepoRef, input: IPostComment, signal: AbortSignal): Promise<void>;
  resolveThread(repo: RepoRef, threadId: string, resolved: boolean, signal: AbortSignal): Promise<void>;
}
