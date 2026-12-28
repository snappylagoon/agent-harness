import type { ProviderId } from "@agent-harness/core";
import type { CommentPage, IssueDetail, IssueListResult, IssueQuery, IssueRef, ProviderCapabilities, TrackerSource } from "./ProviderTypes";

/** Read-only issue browsing. `list` reports "unavailable" as a value; `get` rejects with ForgeErrorCode.NotFound for an unknown issue. */
export interface IssueTracker {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  list(source: TrackerSource, query: IssueQuery, signal: AbortSignal): Promise<IssueListResult>;
  get(source: TrackerSource, ref: IssueRef, signal: AbortSignal): Promise<IssueDetail>;
  comments(source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal): Promise<CommentPage>;
}
