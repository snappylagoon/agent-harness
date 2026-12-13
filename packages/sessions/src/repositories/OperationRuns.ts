import type { OperationId, AgreementReport, CalibrationBin, LatencyAndCost } from "@agent-harness/core";
import type { OperationRunStatus } from "@agent-harness/core/operations/Run";
import type { SessionOperationAttempt, SessionOperationRun } from "../records";

/** A page of a session's runs, newest first. */
export type OperationRunQuery = {
  readonly sessionId: string;
  readonly aspect?: string;
  readonly operation?: OperationId;
  readonly status?: OperationRunStatus;
  readonly turnId?: string;
  readonly limit: number;
  /** Only runs that started before this instant (the page cursor). */
  readonly before?: Date;
};

/** `ISessionOperationRunRepository`: the run record, one row per run and one per executor attempt. */
export interface ISessionOperationRunRepository {
  /** Add a run with its attempts. A run id seen before is left as it is: false, nothing added. */
  insertRun(run: SessionOperationRun, attempts: readonly SessionOperationAttempt[]): Promise<boolean>;

  get(id: string): Promise<SessionOperationRun | null>;

  /** The session's runs, newest first (`startedAt`, then id). */
  list(query: OperationRunQuery): Promise<SessionOperationRun[]>;

  /** The session's most recent runs of an aspect (and operation): what an operation reads of its own history. Newest first. */
  recent(query: { readonly sessionId: string; readonly aspect: string; readonly operation?: OperationId; readonly limit: number }): Promise<SessionOperationRun[]>;

  /** A run's attempts, in order. */
  attemptsFor(runId: string): Promise<SessionOperationAttempt[]>;

  /** The attempts of an operation (any session, any tenant) since an instant, with the time their run started: shadow agreement and calibration. */
  listAttempts(query: { readonly operation: OperationId; readonly since: Date }): Promise<SessionOperationAttempt[]>;

  /** Set `features` to null on the attempts of runs that started before `olderThan`; the rows stay. Returns how many changed. */
  purgeOperationFeatures(olderThan: Date): Promise<number>;

  /**
   * Shadow attempts against the decided answer of the same run (a non-shadow attempt that is ok, whose answer is the run's
   * `result`; the shadow's answer is `features.answer`): counts of agree, disagree and abstain, and the rate.
   */
  agreement(query: { readonly operation: OperationId; readonly shadowModel?: string; readonly since?: Date }): Promise<AgreementReport>;

  /** The shadow model's confidence against agreement with the decided answer, in `bins` (default 10) bins over 0..1. */
  calibration(query: { readonly operation: OperationId; readonly model: string; readonly bins?: number; readonly since?: Date }): Promise<CalibrationBin[]>;

  /** p50 and p95 latency and the summed `usage.cost` of a model's attempts of an operation. */
  latencyAndCost(query: { readonly operation: OperationId; readonly model: string }): Promise<LatencyAndCost>;
}
