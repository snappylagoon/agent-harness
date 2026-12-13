/**
 * `ISessionEventRepository`: which of a turn's commit events the journal has already applied.
 *
 * A commit event is `(turnId, seq)`, and the journal writes its marker in the same transaction as the rows the event made,
 * so an event delivered twice is a no-op. Gaps in `seq` are normal: an observe event takes a number the journal never sees.
 */
export interface ISessionEventRepository {
  applied(turnId: string, seq: number): Promise<boolean>;

  /** Record that `(turnId, seq)` was applied. The caller commits it with the rows the event wrote. */
  mark(turnId: string, seq: number, kind: string): Promise<void>;

  /** The highest `seq` applied for the turn; 0 when none. */
  last(turnId: string): Promise<number>;
}
