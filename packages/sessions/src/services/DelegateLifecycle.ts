import type { AiTurnOutcome } from "@agent-harness/agent";
import type { AiCaller, Clock } from "@agent-harness/core";
import type { IAccessPolicy } from "../Access";
import type { SessionJob } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { DelegateResultNotes } from "./DelegateIssues";

export const NO_DELEGATE_NOTES: DelegateResultNotes = { issue: null, review: false };

export interface DelegatePrepareInput {
  readonly uow: ISessionUnitOfWork;
  readonly parentSessionId: string;
  readonly parentTenant: string;
  readonly parentLabels: Readonly<Record<string, string>>;
  readonly caller: AiCaller;
  readonly delegate: string;
  readonly task: string;
  readonly issueNumber: number | undefined;
  readonly scopedIssueId: string | undefined;
  readonly scrub: ((text: string) => string) | undefined;
  readonly access: IAccessPolicy;
  readonly clock: Clock;
}

export interface DelegateStartInput {
  readonly unit: ISessionUnitOfWork;
  readonly childSessionId: string;
  readonly childTurnId: string;
  readonly jobId: string | null;
  readonly agentRef: string;
}

export interface DelegateSettleInput {
  readonly unit: ISessionUnitOfWork;
  readonly status: AiTurnOutcome;
  readonly said: string;
}

export interface DelegatePreparedRun {
  /** Merged labels to attach to the child session. */
  readonly labels: Readonly<Record<string, string>>;
  /** Initial turn prompt message for the child session. */
  readonly message: string;
  /** Runs inside the child creation transaction before `unit.commit()`. */
  onStart(input: DelegateStartInput): Promise<void>;
  /** Runs after the child turn finishes or fails; commits its own transaction on `unit`. */
  onSettle(input: DelegateSettleInput): Promise<void>;
  /** Always invoked in `finally` when the delegation exits (for active-run tracking / deferred disposal). */
  onRelease?(): void;
}

/**
 * Plugin-owned delegation lifecycle boundary (`SessionEnv.delegateLifecycle`).
 * Keeps `SessionSubAgents` and `SessionJobs` free of direct task/issue rules while letting the owning
 * plugin participate in the child's creation and settlement transactions.
 */
export interface IDelegateLifecycle {
  prepare(input: DelegatePrepareInput): Promise<DelegatePreparedRun | null>;
  resultNotes(uow: ISessionUnitOfWork, job: Pick<SessionJob, "sessionId" | "childSessionId" | "state">): Promise<DelegateResultNotes>;
}
