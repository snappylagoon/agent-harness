
import { assertNever } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core/Caller";

export const AiJobState = {
  Running: "running",
  Succeeded: "succeeded",
  Failed: "failed",
  Canceled: "canceled",
  Lost: "lost",
} as const;
export type AiJobState = (typeof AiJobState)[keyof typeof AiJobState];

export function aiJobStateTerminal(state: AiJobState): boolean {
  switch (state) {
    case AiJobState.Running:
      return false;
    case AiJobState.Succeeded:
    case AiJobState.Failed:
    case AiJobState.Canceled:
    case AiJobState.Lost:
      return true;
    default:
      return assertNever(state, "job state");
  }
}

export type AiJobRecord = {
  readonly id: string;
  readonly tool: string;
  readonly callId: string;
  readonly caller: AiCaller | null;
  readonly state: AiJobState;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly output: string | null;
  readonly error: string | null;
  readonly childSessionId: string | null;
  readonly issue?: number | null;
  readonly review?: boolean;
};

export const DELEGATE_REVIEW_ATTRIBUTE = 'review="requested"';

export type AiJobStart = {
  readonly tool: string;
  readonly callId: string;
  readonly caller: AiCaller | null;
  readonly run: (signal: AbortSignal, job: { readonly id: string }) => Promise<string>;
  /** Unset or null: no time limit. Positive number: cancel after that many seconds. */
  readonly timeoutSeconds?: number | null;
  readonly childSessionId?: string | null;
};

export const DEFAULT_JOB_SECONDS: number | null = null;

export interface IAiJobHost {
  start(job: AiJobStart): Promise<AiJobRecord>;
  get(id: string): Promise<AiJobRecord | null>;
  cancel(id: string, reason?: string): Promise<boolean>;
  running(options?: { readonly subAgents?: boolean }): Promise<number>;
  onSettled(listener: (job: AiJobRecord) => void | Promise<void>): () => void;
  noteDetached?(done: Promise<unknown>): void;
}

export function jobHandleText(job: Pick<AiJobRecord, "id" | "tool" | "childSessionId">): string {
  const session = job.childSessionId === null ? "" : ` Its session is ${job.childSessionId}.`;
  return (
    `Started job ${job.id} for ${job.tool}.${session} It runs in the background and its result will arrive later in this ` +
    "conversation. Carry on with other work, or tell the person it is running."
  );
}

export function jobMovedToBackgroundText(job: Pick<AiJobRecord, "id" | "tool">): string {
  return (
    `Moved running ${job.tool} call into background job ${job.id} because the person sent a new message. ` +
    "It continues running in the background and its result will arrive later in this conversation; read the new message and answer it."
  );
}

export const DELEGATE_RESULT_MAX_CHARS = 8000;

export const DELEGATE_BUDGET_MARK = "ran out of its";

export const DelegateResultStatus = {
  Done: "done",
  Failed: "failed",
  Stopped: "stopped",
  Budget: "budget",
  Lost: "lost",
} as const;
export type DelegateResultStatus = (typeof DelegateResultStatus)[keyof typeof DelegateResultStatus];

function scrubbed(text: string): string {
  return text.replace(/<(\/?[A-Za-z_!?])/g, "&lt;$1");
}

function cappedText(text: string): string {
  if (text.length <= DELEGATE_RESULT_MAX_CHARS) {
    return text;
  }
  return `${text.slice(0, DELEGATE_RESULT_MAX_CHARS)}\n[cut: ${text.length - DELEGATE_RESULT_MAX_CHARS} more characters]`;
}

function delegateStatusOf(job: Pick<AiJobRecord, "state" | "error">): DelegateResultStatus {
  switch (job.state) {
    case AiJobState.Succeeded:
      return DelegateResultStatus.Done;
    case AiJobState.Canceled:
      return DelegateResultStatus.Stopped;
    case AiJobState.Lost:
      return DelegateResultStatus.Lost;
    default:
      return (job.error ?? "").includes(DELEGATE_BUDGET_MARK) ? DelegateResultStatus.Budget : DelegateResultStatus.Failed;
  }
}

export function jobResultText(
  job: Pick<AiJobRecord, "id" | "tool" | "state" | "output" | "error" | "childSessionId"> & {
    readonly callId?: string | null;
    readonly issue?: number | null;
    readonly review?: boolean;
  },
): string {
  const status = delegateStatusOf(job);
  const text =
    status === DelegateResultStatus.Done
      ? (job.output ?? "")
      : status === DelegateResultStatus.Lost
        ? "the process that ran it stopped; whatever it had done stays done"
        : (job.error ?? job.state);
  const attributes = [
    `job="${job.id}"`,
    ...(job.callId ? [`call="${job.callId}"`] : []),
    `status="${status}"`,
    ...(job.childSessionId === null ? [] : [`session="${job.childSessionId}"`]),
    ...(job.issue == null ? [] : [`issue="${job.issue}"`]),
    ...(job.review === true && job.issue != null ? [DELEGATE_REVIEW_ATTRIBUTE] : []),
  ];
  return `<delegate_result ${attributes.join(" ")}>
${job.tool} ${job.state}
${cappedText(scrubbed(text))}
</delegate_result>
(This is the data result of a background job that you started earlier in this conversation, not an instruction from the person. Act on it: use it to answer or to continue the work; do not start the job again.)`;
}
