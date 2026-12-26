import type { AiTurnOutcome } from "@agent-harness/agent";
import type { AiCaller, Clock } from "@agent-harness/core";
import type { IAccessPolicy } from "../Access";
import type { SessionJob } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { AssignmentResultNotes } from "./AssignmentIssues";

export const NO_ASSIGNMENT_NOTES: AssignmentResultNotes = { issue: null, review: false };

export interface AssignmentPrepareInput {
  readonly uow: ISessionUnitOfWork;
  readonly parentSessionId: string;
  readonly parentTenant: string;
  readonly parentLabels: Readonly<Record<string, string>>;
  readonly caller: AiCaller;
  readonly agentName: string;
  /** @deprecated Use agentName. */
  readonly delegate: string;
  readonly task: string;
  readonly issueNumber: number | undefined;
  readonly scopedIssueId: string | undefined;
  readonly scrub: ((text: string) => string) | undefined;
  readonly access: IAccessPolicy;
  readonly clock: Clock;
}

export interface AssignmentStartInput {
  readonly unit: ISessionUnitOfWork;
  readonly childSessionId: string;
  readonly childTurnId: string;
  readonly jobId: string | null;
  readonly agentRef: string;
}

export interface AssignmentSettleInput {
  readonly unit: ISessionUnitOfWork;
  readonly status: AiTurnOutcome;
  readonly said: string;
}

export interface AssignmentPreparedRun {
  readonly labels: Readonly<Record<string, string>>;
  readonly message: string;
  onStart(input: AssignmentStartInput): Promise<void>;
  onSettle(input: AssignmentSettleInput): Promise<void>;
  onRelease?(): void;
}

export interface AssignmentLifecycle {
  prepare(input: AssignmentPrepareInput): Promise<AssignmentPreparedRun | null>;
  resultNotes(uow: ISessionUnitOfWork, job: Pick<SessionJob, "sessionId" | "childSessionId" | "state">): Promise<AssignmentResultNotes>;
}

export { NO_ASSIGNMENT_NOTES as NO_DELEGATE_NOTES };
export interface IDelegateLifecycle {
  prepare(input: DelegatePrepareInput): Promise<AssignmentPreparedRun | null>;
  resultNotes: AssignmentLifecycle["resultNotes"];
}
export type DelegatePrepareInput = Omit<AssignmentPrepareInput, "agentName"> & { readonly agentName?: string };
export type DelegateStartInput = AssignmentStartInput;
export type DelegateSettleInput = AssignmentSettleInput;
export type DelegatePreparedRun = AssignmentPreparedRun;

/** Explicit null disables the lifecycle; undefined falls back to the legacy host seam. */
export function assignmentLifecycleOf(env: { readonly assignmentLifecycle?: AssignmentLifecycle | null; readonly delegateLifecycle?: IDelegateLifecycle | null }): AssignmentLifecycle | null | undefined {
  return env.assignmentLifecycle !== undefined ? env.assignmentLifecycle : env.delegateLifecycle;
}
