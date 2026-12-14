/** Metadata on the one actual claimed parent turn, shared by Source and its trusted ledger reader. */
export const SelfEditParentMetadata = {
  JobId: "self_edit_job_id",
  StartAttempt: "self_edit_start_attempt",
  ConfigurationDigest: "self_edit_config_digest",
} as const;
export const SELF_EDIT_CONFIGURATION_DIGEST_METADATA = SelfEditParentMetadata.ConfigurationDigest;
export function selfEditParentRef(jobId: string, startAttempt: number): string {
  if (!jobId.trim() || !Number.isSafeInteger(startAttempt) || startAttempt < 1) throw new Error("Invalid self-edit parent identity");
  return `selfedit:${jobId}:${startAttempt}`;
}
