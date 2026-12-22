/** The fact published, in the same transaction as the row, when a checkpoint summary of a session timeline is stored. */
export type SessionSummaryStoredData = {
  readonly session_id: string;
  readonly timeline_id: string;
  readonly summary_id: string;
  readonly revision: number;
};
