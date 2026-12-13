import { newId } from "@agent-harness/core";
import type { IssueActorKind, IssueEventKind } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * One entry of an issue's log (`issue_events`), append-only: never updated, never deleted but with its issue. `seq` orders the
 * entries of one issue (the repository gives it on append); `data` is what the kind needs (`from` and `to`, a label, a comment text).
 */
export type IssueEvent = {
  id: string;
  issueId: string;
  seq: number;
  kind: IssueEventKind;
  actorKind: IssueActorKind;
  actorRef: string;
  data: Record<string, unknown> | null;
  createdAt: Date;
};

export function newIssueEvent(init: Init<IssueEvent, "issueId" | "kind" | "actorKind" | "actorRef">): IssueEvent {
  return { id: newId(), seq: 0, data: null, createdAt: new Date(), ...init };
}
