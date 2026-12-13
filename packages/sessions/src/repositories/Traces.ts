import type { SessionTurnTrace } from "../records";

/** `ISessionTraceRepository`: the manifest of a turn's trace, one row for each span; the lines themselves are in a `TraceStore`. */
export interface ISessionTraceRepository {
  add(span: SessionTurnTrace): Promise<void>;

  get(spanId: string): Promise<SessionTurnTrace | null>;

  save(span: SessionTurnTrace): Promise<void>;

  /** The spans of a turn, by attempt. */
  ofTurn(turnId: string): Promise<readonly SessionTurnTrace[]>;
}
