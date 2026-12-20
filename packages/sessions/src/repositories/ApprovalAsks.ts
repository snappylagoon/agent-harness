import type { SessionApprovalAsk, SessionApprovalState } from "../records";

export interface ISessionApprovalAskRepository {
  add(ask: SessionApprovalAsk): Promise<void>;

  get(id: string): Promise<SessionApprovalAsk | null>;

  save(ask: SessionApprovalAsk): Promise<void>;

  ofRoot(
    rootSessionId: string,
    options?: { readonly states?: readonly SessionApprovalState[]; readonly askId?: string },
  ): Promise<readonly SessionApprovalAsk[]>;

  pendingOf(raisedSessionId: string): Promise<readonly SessionApprovalAsk[]>;

  pendingCounts(raisedSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>>;

  pending(options?: { readonly limit?: number }): Promise<readonly SessionApprovalAsk[]>;

  close(
    id: string,
    end: {
      readonly state: SessionApprovalState;
      readonly answer?: Record<string, unknown> | null;
      readonly answeredBy?: string | null;
      readonly at: Date;
    },
  ): Promise<boolean>;
}
