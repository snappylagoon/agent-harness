import { newId } from "@agent-harness/core";
import type { IssueActorKind, IssueEventKind } from "@agent-harness/core";
import type { Init } from "./Init";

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
