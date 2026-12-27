import { ASSIGNMENT_RESULT_STATUSES, RequestOriginKind, parseAssignmentResults } from "@agent-harness/client-sdk";

import type { Dict } from "../../lib/Json";
import { textOf } from "../../feed/Reducer";
import { agentResultLabel, questionLabel } from "../subagents/Rows";
import { AgentBlockKind, parseAgentBlock } from "./AgentBlocks";
import type { QueueEntry } from "./useQueue";

export type QueueOrigin = NonNullable<QueueEntry["origin"]>;
export type QueueOutcome = (typeof ASSIGNMENT_RESULT_STATUSES)[number];

export const QueueUpdateKind = { Result: "result", Question: "question" } as const;
export type QueueUpdateKind = (typeof QueueUpdateKind)[keyof typeof QueueUpdateKind];

export type QueueUpdate = {
  readonly id: string;
  readonly kind: QueueUpdateKind;
  readonly origin: QueueOrigin;
  readonly label: string;
  readonly outcome: QueueOutcome | null;
  readonly outcomeLabel: string | null;
  readonly summary: string;
  readonly timing: string;
};

export function textOfEntry(entry: QueueEntry): string {
  return textOf(entry.content as unknown as Dict);
}

const OUTCOME_LABEL: Readonly<Record<QueueOutcome, string>> = {
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  budget: "Budget",
  lost: "Lost",
};

const SUMMARY_CHARS = 200;

function summarize(text: string): string {
  const line = text.split("\n").find((one) => one.trim() !== "")?.trim() ?? "";
  return line.length <= SUMMARY_CHARS ? line : `${line.slice(0, SUMMARY_CHARS - 1)}…`;
}

function timingOf(entry: QueueEntry): string {
  if (entry.delivery !== null && entry.delivery !== undefined) {
    return "Delivery is being confirmed";
  }
  if (entry.origin?.kind === RequestOriginKind.AssignmentResult) {
    return entry.kind === "steer" ? "Next step or result batch" : "Queued for a result batch";
  }
  return entry.kind === "steer" ? "Before the next model call" : "Next turn";
}

function resultSummary(text: string, jobId: string): string {
  const { results } = parseAssignmentResults(text);
  const matched = results.find((result) => result.job_id === jobId) ?? results[0];
  return matched === undefined ? "" : matched.summary;
}

function questionSummary(text: string): string {
  const { block } = parseAgentBlock(text);
  return block !== null && block.kind === AgentBlockKind.Question ? summarize(block.text) : "";
}

function labelOf(origin: QueueOrigin): { readonly kind: QueueUpdateKind; readonly label: string } {
  switch (origin.kind) {
    case RequestOriginKind.AssignmentResult:
      return { kind: QueueUpdateKind.Result, label: origin.tool === null ? "Sub-agent result" : agentResultLabel(origin.tool) };
    case RequestOriginKind.BackgroundResult:
      return { kind: QueueUpdateKind.Result, label: origin.tool === null ? "Background job" : `Background ${origin.tool}` };
    case RequestOriginKind.AssignmentQuestion:
      return { kind: QueueUpdateKind.Question, label: origin.tool === null ? "Question from a sub-agent" : questionLabel(origin.tool) };
    default:
      return { kind: QueueUpdateKind.Result, label: "Internal update" };
  }
}

/** Safe presentation of a host-authored queue update. Never renders the raw envelope or its instructions. */
export function updateOf(entry: QueueEntry): QueueUpdate | null {
  const origin = entry.origin;
  if (origin === null || origin === undefined) {
    return null;
  }
  const text = textOfEntry(entry);
  const { kind, label } = labelOf(origin);
  const outcome = kind === QueueUpdateKind.Result ? (origin.outcome ?? null) : null;
  const summary = kind === QueueUpdateKind.Question ? questionSummary(text) : resultSummary(text, origin.jobId ?? "");
  return {
    id: entry.id,
    kind,
    origin,
    label,
    outcome,
    outcomeLabel: outcome === null ? null : OUTCOME_LABEL[outcome],
    summary,
    timing: timingOf(entry),
  };
}

export function resultsOnly(items: readonly { entry: Pick<QueueEntry, "origin"> }[]): boolean {
  return items.length > 0 && items.every(item => item.entry.origin?.kind === RequestOriginKind.AssignmentResult);
}

export function queueTimingNote(
  waiting: {
    readonly steering: readonly unknown[];
    readonly queued: readonly unknown[];
  },
  running: boolean,
): string {
  const nextTurn = waiting.queued.length > 0;
  const steering = waiting.steering.length > 0;
  if (!running || (!steering && !nextTurn)) {
    return "Waiting to send";
  }
  if (steering && nextTurn) {
    return "Sends right away; the rest after agent finishes working";
  }
  if (steering) {
    return "Sends right away";
  }
  return "Sends after agent finishes working";
}
