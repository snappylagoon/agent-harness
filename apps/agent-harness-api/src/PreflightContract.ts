/** Lightweight process metadata shared with trusted preflight runners. */
export const PREFLIGHT_EVENT = "preflight";
export const PREFLIGHT_NOT_TOLERATED_EXIT = 3;
export type StorageWitness = { eventSeq: number; eventId: string; schemaVersion: number };
export type SnapshotProof = StorageWitness & { digest: string; bytes: number };
