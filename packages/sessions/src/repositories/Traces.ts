import type { SessionTurnTrace } from "../records";

export interface ISessionTraceRepository {
  add(span: SessionTurnTrace): Promise<void>;

  get(spanId: string): Promise<SessionTurnTrace | null>;

  save(span: SessionTurnTrace): Promise<void>;

  ofTurn(turnId: string): Promise<readonly SessionTurnTrace[]>;
}
