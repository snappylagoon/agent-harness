import type { HarnessSession, HarnessSessionKey } from "../records/HarnessSession";

export type HarnessSessionIdentity = Pick<HarnessSession, "nativeSessionId" | "cwd">;
export type HarnessSessionCoverage = HarnessSessionIdentity & Pick<HarnessSession, "coveredThroughMessageId">;

export interface IHarnessSessionRepository {
  find(key: HarnessSessionKey): Promise<HarnessSession | null>;

  /** Keeps creation time. Changing native identity or cwd resets coverage to null. */
  upsert(key: HarnessSessionKey, identity: HarnessSessionIdentity): Promise<HarnessSession>;

  /** Compare-and-set; false means missing/replaced history or a stale coverage writer.
   * The caller orders markers in timeline order; ids themselves are opaque.
   */
  updateCoverage(key: HarnessSessionKey, expected: HarnessSessionCoverage, coveredThroughMessageId: string | null): Promise<boolean>;
}
