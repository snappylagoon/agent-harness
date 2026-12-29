/** Native history is private to one tenant/session/timeline/harness tuple. */
export type HarnessSessionKey = {
  tenant: string;
  sessionId: string;
  timelineId: string;
  harnessId: string;
};

/** Filesystem state paths are derived by the host and are never persisted here. */
export type HarnessSession = HarnessSessionKey & {
  nativeSessionId: string;
  cwd: string;
  coveredThroughMessageId: string | null;
  createdAt: Date;
  updatedAt: Date;
};
