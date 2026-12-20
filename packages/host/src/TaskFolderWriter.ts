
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

export function taskFolderWriter(candidates: readonly WriterCandidate[]): string | null {
  const open = candidates.filter((one) => !one.closed).sort(compare);
  return open[0]?.sessionId ?? null;
}

export function mustRefuseWrite(sessionId: string, writerId: string | null): boolean {
  return writerId !== null && writerId !== sessionId;
}
