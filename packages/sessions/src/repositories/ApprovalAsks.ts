import type { SessionApprovalAsk, SessionApprovalState } from "../records";

/** `ISessionApprovalAskRepository`: the approvals sub-agents raised at their origin session, closed once. */
export interface ISessionApprovalAskRepository {
  add(ask: SessionApprovalAsk): Promise<void>;

  get(id: string): Promise<SessionApprovalAsk | null>;

  save(ask: SessionApprovalAsk): Promise<void>;

  /** The asks of one origin session (every session below it has its asks there), oldest first; all states when none is given. */
  ofRoot(
    rootSessionId: string,
    options?: { readonly states?: readonly SessionApprovalState[]; readonly askId?: string },
  ): Promise<readonly SessionApprovalAsk[]>;

  /** The pending asks of one sub-agent's session. */
  pendingOf(raisedSessionId: string): Promise<readonly SessionApprovalAsk[]>;

  /** How many pending asks each of these sub-agents' sessions holds, in one grouped read: a session with none is absent. */
  pendingCounts(raisedSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>>;

  /** Every pending ask, oldest first: what a sweep checks. */
  pending(options?: { readonly limit?: number }): Promise<readonly SessionApprovalAsk[]>;

  /**
   * Close a `pending` ask, once and atomically: `false` when it was closed first (another answerer, a cancel, a sweep). The
   * loaded record, if there is one, shows the change.
   */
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
