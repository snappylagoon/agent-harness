import type { OperationId, AgreementReport, CalibrationBin, LatencyAndCost } from "@agent-harness/core";
import type { OperationRunStatus } from "@agent-harness/core/operations/Run";
import type { SessionOperationAttempt, SessionOperationRun } from "../records";

export type OperationRunQuery = {
  readonly sessionId: string;
  readonly aspect?: string;
  readonly operation?: OperationId;
  readonly status?: OperationRunStatus;
  readonly turnId?: string;
  readonly limit: number;
  readonly before?: Date;
};

export interface ISessionOperationRunRepository {
  insertRun(run: SessionOperationRun, attempts: readonly SessionOperationAttempt[]): Promise<boolean>;

  get(id: string): Promise<SessionOperationRun | null>;

  list(query: OperationRunQuery): Promise<SessionOperationRun[]>;

  recent(query: { readonly sessionId: string; readonly aspect: string; readonly operation?: OperationId; readonly limit: number }): Promise<SessionOperationRun[]>;

  attemptsFor(runId: string): Promise<SessionOperationAttempt[]>;

  listAttempts(query: { readonly operation: OperationId; readonly since: Date }): Promise<SessionOperationAttempt[]>;

  purgeOperationFeatures(olderThan: Date): Promise<number>;

  agreement(query: { readonly operation: OperationId; readonly shadowModel?: string; readonly since?: Date }): Promise<AgreementReport>;

  calibration(query: { readonly operation: OperationId; readonly model: string; readonly bins?: number; readonly since?: Date }): Promise<CalibrationBin[]>;

  latencyAndCost(query: { readonly operation: OperationId; readonly model: string }): Promise<LatencyAndCost>;
}
