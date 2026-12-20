import { z } from "zod";
import { assertNever, newId } from "@agent-harness/core";
import type { Init } from "./Init";

export const FileIngestState = {
  Pending: "pending",
  Extracting: "extracting",
  Ready: "ready",
  Failed: "failed",
  Unsupported: "unsupported",
  Skipped: "skipped",
} as const;
export type FileIngestState = (typeof FileIngestState)[keyof typeof FileIngestState];

export const FileIngestError = {
  ScreenFailed: "screen_failed",
  BlobMissing: "blob_missing",
  GivenUp: "given_up",
} as const;
export type FileIngestError = (typeof FileIngestError)[keyof typeof FileIngestError];

export const SessionFileSchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  sessionId: z.string().min(1),
  messageId: z.string().min(1).nullable(),
  name: z.string().min(1),
  mediaType: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  storeKey: z.string().min(1),
  createdBy: z.string().min(1),
  createdAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
  ingestState: z.enum([FileIngestState.Pending, FileIngestState.Extracting, FileIngestState.Ready, FileIngestState.Failed, FileIngestState.Unsupported, FileIngestState.Skipped]),
  ingestAttempts: z.number().int().nonnegative(),
  ingestError: z.string().nullable(),
  ingestedAt: z.date().nullable(),
  extractor: z.string().nullable(),
  extractorVersion: z.string().nullable(),
  unitCount: z.number().int().nonnegative(),
  ingestClaimedBy: z.string().nullable(),
  ingestClaimedUntil: z.date().nullable(),
});
export type SessionFile = z.infer<typeof SessionFileSchema>;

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

export const FILE_INGEST_STATES: readonly FileIngestState[] = Object.values(FileIngestState);

export const IngestEventKind = {
  Claim: "claim",
  Lapse: "lapse",
  Finish: "finish",
  Fail: "fail",
  GiveUp: "give_up",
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

export function ingestSources(event: IngestEvent): readonly FileIngestState[] {
  return FILE_INGEST_STATES.filter((state) => ingestStep(state, event) !== null);
}

export function ingestTarget(event: IngestEvent): FileIngestState | null {
  const [source] = ingestSources(event);
  return source === undefined ? null : ingestStep(source, event);
}

export function ingestLeaseLapsed(file: Pick<SessionFile, "ingestState" | "ingestClaimedUntil">, now: Date): boolean {
  return file.ingestState === FileIngestState.Extracting && (file.ingestClaimedUntil?.getTime() ?? 0) <= now.getTime();
}

export function isClaimable(file: Pick<SessionFile, "ingestState" | "ingestClaimedUntil" | "deletedAt">, now: Date): boolean {
  if (file.deletedAt !== null || ingestStep(file.ingestState, { kind: IngestEventKind.ReadNow }) === null) {
    return false;
  }
  return file.ingestState !== FileIngestState.Extracting || ingestLeaseLapsed(file, now);
}
