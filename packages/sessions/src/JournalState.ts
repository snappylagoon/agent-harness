
export type JournalState = {
  failed: unknown;
  hasFailed: boolean;
  abandoned: boolean;
  lastEventAt: Date | null;
};

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
