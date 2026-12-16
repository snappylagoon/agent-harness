/**
 * One writer per task folder (docs/PROJECTS.md, "Binding to sessions").
 *
 * Many sessions may be bound to one task folder. All of them read. Only one writes: the earliest bound session that is not closed.
 * The binding has no bound-at column, so "earliest bound" means the earliest created session: order by `createdAt` ascending,
 * a null `createdAt` last, then by session id.
 */

/** A session bound to a task folder, as far as the writer rule needs it. */
export type WriterCandidate = {
  readonly sessionId: string;
  readonly createdAt: Date | null;
  readonly closed: boolean;
};

function compare(a: WriterCandidate, b: WriterCandidate): number {
  if (a.createdAt !== null && b.createdAt !== null && a.createdAt.getTime() !== b.createdAt.getTime()) {
    return a.createdAt.getTime() - b.createdAt.getTime();
  }
  if ((a.createdAt === null) !== (b.createdAt === null)) {
    return a.createdAt === null ? 1 : -1;
  }
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
}

/** The session that may write: the earliest bound session that is not closed; null when there is none. */
export function taskFolderWriter(candidates: readonly WriterCandidate[]): string | null {
  const open = candidates.filter((one) => !one.closed).sort(compare);
  return open[0]?.sessionId ?? null;
}

/** True when the task folder has a writer and it is another session. */
export function mustRefuseWrite(sessionId: string, writerId: string | null): boolean {
  return writerId !== null && writerId !== sessionId;
}
