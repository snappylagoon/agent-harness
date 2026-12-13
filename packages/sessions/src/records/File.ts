import { z } from "zod";
import { assertNever, newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * The metadata of one attachment of a session: a `SessionFile`, one row per attachment. The bytes are not here; they are
 * in the file store, under `storeKey`. Two rows of a tenant may share a blob (the same `sha256`), so a blob is removed only
 * when no live row of the tenant references it (`ISessionFiles.countRefs`).
 *
 * `messageId` is null until a message references the file. A removed attachment keeps its row with `deletedAt` set, so
 * "the file I sent is gone" stays answerable; the row stops counting as a reference at once.
 */
/**
 * Where a file is on its way into search (docs/FILES.md, "Ingestion"). `pending`: an extractor takes its type and it waits for the
 * extraction job; `extracting`: a job holds it (a lease, `ingestClaimedUntil`); `ready`: its text units are stored; `failed`: the
 * extractor could not read it (`ingestError` says why); `unsupported`: no extractor takes its type, or the extractor refuses it by
 * design; `skipped`: not ingested (no extractor was mounted at attach, or `files.ingest` is off).
 */
export const FileIngestState = {
  Pending: "pending",
  Extracting: "extracting",
  Ready: "ready",
  Failed: "failed",
  Unsupported: "unsupported",
  Skipped: "skipped",
} as const;
export type FileIngestState = (typeof FileIngestState)[keyof typeof FileIngestState];

/** What `ingestError` holds besides the extractor's own codes (`FileExtractionCode`: unsupported, too_large, corrupt, timeout, limit_exceeded). */
export const FileIngestError = {
  /** The host's screen threw on the text of a unit. */
  ScreenFailed: "screen_failed",
  /** The blob is gone from the file store. */
  BlobMissing: "blob_missing",
  /** Tried the most it may be (the embedder's limit) without success. */
  GivenUp: "given_up",
} as const;
export type FileIngestError = (typeof FileIngestError)[keyof typeof FileIngestError];

export const SessionFileSchema = z.object({
  /** From `newId`. */
  id: z.string().min(1),
  tenant: z.string().min(1),
  sessionId: z.string().min(1),
  messageId: z.string().min(1).nullable(),
  /** The name the caller gave it: display only, never a path. */
  name: z.string().min(1),
  mediaType: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  /** Lowercase hex of the content. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Where the file store keeps the blob. */
  storeKey: z.string().min(1),
  /** The caller's id. */
  createdBy: z.string().min(1),
  /** Null until stored: the repository sets it. */
  createdAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
  /** The state of the file's extraction into text units (`FileIngestState`). */
  ingestState: z.enum([FileIngestState.Pending, FileIngestState.Extracting, FileIngestState.Ready, FileIngestState.Failed, FileIngestState.Unsupported, FileIngestState.Skipped]),
  /** Tries the extraction job has spent on it (the embedder's attempt accounting). */
  ingestAttempts: z.number().int().nonnegative(),
  /** A stable code (`FileIngestError`) when the state is `failed` or `unsupported`; otherwise null. */
  ingestError: z.string().nullable(),
  /** When the units were stored; null until `ready`. */
  ingestedAt: z.date().nullable(),
  /** The extractor that made the units, and its version: so a file can be extracted again when the extractor changes. */
  extractor: z.string().nullable(),
  extractorVersion: z.string().nullable(),
  /** How many units are stored. */
  unitCount: z.number().int().nonnegative(),
  /** The extraction job holding the file, and until when (a lease: a dead worker lets go by the clock). */
  ingestClaimedBy: z.string().nullable(),
  ingestClaimedUntil: z.date().nullable(),
});
export type SessionFile = z.infer<typeof SessionFileSchema>;

/** What may still reference a blob once rows are gone or removed: where it is, and whose it is. */
export type SessionFileBlob = Pick<SessionFile, "tenant" | "sha256" | "storeKey">;

export function newSessionFile(
  init: Init<SessionFile, "tenant" | "sessionId" | "name" | "mediaType" | "bytes" | "sha256" | "storeKey" | "createdBy">,
): SessionFile {
  return {
    id: newId(),
    messageId: null,
    createdAt: null,
    deletedAt: null,
    ingestState: FileIngestState.Skipped,
    ingestAttempts: 0,
    ingestError: null,
    ingestedAt: null,
    extractor: null,
    extractorVersion: null,
    unitCount: 0,
    ingestClaimedBy: null,
    ingestClaimedUntil: null,
    ...init,
  };
}

/** Every ingest state, in the enum's order. */
export const FILE_INGEST_STATES: readonly FileIngestState[] = Object.values(FileIngestState);

/**
 * What can happen to a file's ingestion, as one table (`ingestStep`); the raw `UPDATE`s of the repository take their `WHERE` states from
 * `ingestSources`, so the rule and the SQL cannot drift. `ready`, `failed` and `unsupported` are sinks here (a file is ingested again
 * only by being attached again).
 */
export const IngestEventKind = {
  /** `pending` to `extracting`: a job takes the file under a lease. */
  Claim: "claim",
  /** `extracting` to `pending`: the lease ran out or the pass let it go; a lapsed lease costs one attempt. */
  Lapse: "lapse",
  /** `extracting` to its end: `to` is `ready`, `failed` or `unsupported`. */
  Finish: "finish",
  /** An attempt failed: `extracting` to `failed` when no attempt is left (`exhausted`), else back to `pending`. */
  Fail: "fail",
  /** `pending` to `failed`: tried the most it may be, whoever lowered the limit. */
  GiveUp: "give_up",
  /** The text is read now, outside the job (the resolver): from a state that waits (`pending`, `skipped`) or whose lease lapsed, to `ready`. */
  ReadNow: "read_now",
} as const;
export type IngestEventKind = (typeof IngestEventKind)[keyof typeof IngestEventKind];

export type IngestEvent =
  | { readonly kind: typeof IngestEventKind.Claim }
  | { readonly kind: typeof IngestEventKind.Lapse }
  | { readonly kind: typeof IngestEventKind.Finish; readonly to: FileIngestState }
  | { readonly kind: typeof IngestEventKind.Fail; readonly exhausted: boolean }
  | { readonly kind: typeof IngestEventKind.GiveUp }
  | { readonly kind: typeof IngestEventKind.ReadNow };

/** Where `event` takes a file in `state`; null when the rule refuses it. */
export function ingestStep(state: FileIngestState, event: IngestEvent): FileIngestState | null {
  switch (event.kind) {
    case IngestEventKind.Claim:
      return state === FileIngestState.Pending ? FileIngestState.Extracting : null;
    case IngestEventKind.Lapse:
      return state === FileIngestState.Extracting ? FileIngestState.Pending : null;
    case IngestEventKind.Finish:
      return state === FileIngestState.Extracting &&
        (event.to === FileIngestState.Ready || event.to === FileIngestState.Failed || event.to === FileIngestState.Unsupported)
        ? event.to
        : null;
    case IngestEventKind.Fail:
      return state === FileIngestState.Extracting ? (event.exhausted ? FileIngestState.Failed : FileIngestState.Pending) : null;
    case IngestEventKind.GiveUp:
      return state === FileIngestState.Pending ? FileIngestState.Failed : null;
    case IngestEventKind.ReadNow:
      return state === FileIngestState.Pending || state === FileIngestState.Skipped || state === FileIngestState.Extracting
        ? FileIngestState.Ready
        : null;
    default:
      return assertNever(event);
  }
}

/** The states `event` can start from, read off `ingestStep`. */
export function ingestSources(event: IngestEvent): readonly FileIngestState[] {
  return FILE_INGEST_STATES.filter((state) => ingestStep(state, event) !== null);
}

/** The state `event` leaves a file in (the same for every source). */
export function ingestTarget(event: IngestEvent): FileIngestState | null {
  const [source] = ingestSources(event);
  return source === undefined ? null : ingestStep(source, event);
}

/** Whether an extraction's lease has lapsed at `now`: a file `extracting` with no live lease has no worker. */
export function ingestLeaseLapsed(file: Pick<SessionFile, "ingestState" | "ingestClaimedUntil">, now: Date): boolean {
  return file.ingestState === FileIngestState.Extracting && (file.ingestClaimedUntil?.getTime() ?? 0) <= now.getTime();
}

/**
 * A file that can be taken for extraction at `now`: live, and `pending`, `skipped` (read now, though the job leaves it) or `extracting`
 * with a lapsed lease. The one rule of `ingestFileNow`; the job's SQL (`claimIngest`) reads its states from `ingestSources`.
 */
export function isClaimable(file: Pick<SessionFile, "ingestState" | "ingestClaimedUntil" | "deletedAt">, now: Date): boolean {
  if (file.deletedAt !== null || ingestStep(file.ingestState, { kind: IngestEventKind.ReadNow }) === null) {
    return false;
  }
  return file.ingestState !== FileIngestState.Extracting || ingestLeaseLapsed(file, now);
}
