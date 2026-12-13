/** What the parts of one turn's journal share: whether it failed or was abandoned, and when the turn last said it was alive. */

/** The journal's own state, read and written by its event writer and its heartbeat, always under its lock. */
export type JournalState = {
  /** The error that ended the journal: every later event is refused with it. */
  failed: unknown;
  hasFailed: boolean;
  /** A sweeper closed the turn while it was running: nothing more is written into it. */
  abandoned: boolean;
  lastEventAt: Date | null;
};

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
