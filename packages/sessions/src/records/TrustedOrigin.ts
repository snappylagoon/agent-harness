import { assignmentStatusOf, AssignmentResultStatus } from "@agent-harness/agent";
import { REQUEST_ORIGIN_KINDS, RequestOriginKind } from "@agent-harness/core";
import type { SessionJob } from "./Job";

export { REQUEST_ORIGIN_KINDS, RequestOriginKind };

/** Host-owned request option: only the hosts' own delivery paths write it. */
export const TRUSTED_ORIGIN = "trusted_origin";

export const TRUSTED_METADATA = {
  Trigger: "trigger",
  JobId: "job_id",
  OriginTurnId: "origin_turn_id",
  OriginCallId: "origin_call_id",
  ContinuesTurnId: "continues_turn_id",
  /** The CLI's own session id that a restart continuation resumes, and the harness that owns it. */
  ResumeSessionId: "resume_session_id",
  ResumeHarness: "resume_harness",
} as const;

/** Metadata keys a client may never set on turns.start or turns.steer. */
export const RESERVED_CLIENT_METADATA: readonly string[] = [
  TRUSTED_ORIGIN,
  TRUSTED_METADATA.Trigger,
  TRUSTED_METADATA.JobId,
  TRUSTED_METADATA.OriginTurnId,
  TRUSTED_METADATA.OriginCallId,
  TRUSTED_METADATA.ContinuesTurnId,
  TRUSTED_METADATA.ResumeSessionId,
  TRUSTED_METADATA.ResumeHarness,
];

type ResultKind = typeof RequestOriginKind.AssignmentResult | typeof RequestOriginKind.BackgroundResult;

export type RequestOrigin =
  | {
      readonly kind: ResultKind;
      readonly outcome: AssignmentResultStatus;
      readonly jobId: string;
      readonly sessionId?: string;
      readonly tool?: string;
    }
  | {
      readonly kind: typeof RequestOriginKind.AssignmentQuestion;
      readonly outcome: null;
      readonly jobId?: string;
      readonly sessionId: string;
      readonly tool?: string;
    };

export function jobRequestOrigin(job: Pick<SessionJob, "id" | "tool" | "state" | "error" | "childSessionId">): RequestOrigin {
  const outcome = assignmentStatusOf(job);
  return job.childSessionId === null
    ? { kind: RequestOriginKind.BackgroundResult, outcome, jobId: job.id, tool: job.tool }
    : { kind: RequestOriginKind.AssignmentResult, outcome, jobId: job.id, sessionId: job.childSessionId, tool: job.tool };
}

export function assignmentResultOrigin(child: { readonly id: string; readonly agentRef: string }, jobId: string): RequestOrigin {
  return {
    kind: RequestOriginKind.AssignmentResult,
    outcome: AssignmentResultStatus.Done,
    jobId,
    sessionId: child.id,
    tool: child.agentRef,
  };
}

export function assignmentQuestionOrigin(
  child: { readonly id: string; readonly agentRef: string },
  jobId: string | null,
): RequestOrigin {
  return {
    kind: RequestOriginKind.AssignmentQuestion,
    outcome: null,
    ...(jobId === null ? {} : { jobId }),
    sessionId: child.id,
    tool: child.agentRef,
  };
}

/** The persisted, snake_case shape kept in `request.options`. */
export function originOption(origin: RequestOrigin): Record<string, unknown> {
  return {
    kind: origin.kind,
    outcome: origin.outcome,
    job_id: origin.jobId ?? null,
    session_id: origin.sessionId ?? null,
    tool: origin.tool ?? null,
  };
}

type Field = { readonly ok: true; readonly value: string | undefined } | { readonly ok: false };

function optionalString(value: unknown): Field {
  if (value === null || value === undefined) return { ok: true, value: undefined };
  return typeof value === "string" && value !== "" ? { ok: true, value } : { ok: false };
}

function isResultStatus(value: unknown): value is AssignmentResultStatus {
  return typeof value === "string" && (Object.values(AssignmentResultStatus) as readonly string[]).includes(value);
}

function isResultKind(value: unknown): value is ResultKind {
  return value === RequestOriginKind.AssignmentResult || value === RequestOriginKind.BackgroundResult;
}

/** Parses only a complete, well-formed host origin; anything else is untrusted (null). */
export function requestOriginOf(options: Readonly<Record<string, unknown>>): RequestOrigin | null {
  const raw = options[TRUSTED_ORIGIN];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const kind = record["kind"];
  const job = optionalString(record["job_id"]);
  const session = optionalString(record["session_id"]);
  const tool = optionalString(record["tool"]);
  if (!job.ok || !session.ok || !tool.ok) {
    return null;
  }
  if (isResultKind(kind)) {
    const outcome = record["outcome"];
    if (!isResultStatus(outcome) || job.value === undefined) {
      return null;
    }
    return {
      kind,
      outcome,
      jobId: job.value,
      ...(session.value === undefined ? {} : { sessionId: session.value }),
      ...(tool.value === undefined ? {} : { tool: tool.value }),
    };
  }
  if (kind === RequestOriginKind.AssignmentQuestion) {
    if (record["outcome"] !== null || session.value === undefined) {
      return null;
    }
    return {
      kind,
      outcome: null,
      ...(job.value === undefined ? {} : { jobId: job.value }),
      sessionId: session.value,
      ...(tool.value === undefined ? {} : { tool: tool.value }),
    };
  }
  return null;
}
