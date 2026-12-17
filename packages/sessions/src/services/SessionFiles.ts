/**
 * Attachments of a session: `attachFile`, `listSessionFiles`, `getSessionFile`, `readSessionFile`, `deleteSessionFile`.
 *
 * - **Who.** Attaching and deleting need the right to run the session, listing and reading the right to view it. A caller who may not
 *   see the session gets the answer for a file that is not there (`file_not_found`): a file's existence is not leaked.
 * - **Blob first, row second.** The bytes are put in the file store, then the row is added in the caller's unit. A failure of the
 *   insert leaves the blob: the put is idempotent, so the same attach again finds it, but the store cannot list blobs, so a blob
 *   whose row never came is the one orphan nothing collects (docs/FILES.md).
 * - **No lock across a store call.** Nothing is written before the put, and the checks before it only read.
 * - **Deleting** marks the row and removes its units, with their vectors; the blob is left to the collector (`collectFileBlobs`, `SessionFileBlobs.ts`).
 * - **Ingesting.** A new file starts `pending` when an extractor takes its type and `files.ingest` is on, else `skipped` (`SessionFileIngest.ts`).
 */
import { type AiCaller, type AiFile, AiErrorCode, aiFileRefOf } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "../files/FileStore";
import type { IFileRange } from "../files/FileStore";
import { emitFileChanged } from "../Hooks";
import { newSessionFile } from "../records";
import type { Session, SessionFile } from "../records";
import { filesAllow, filesPolicy } from "../SettingsLadder";
import { sessionConfigOf } from "./SessionSettings";
import { ingestStateAtAttach } from "./SessionFileIngest";
import { sanitizedFileName, storedMediaType } from "./SessionFileName";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";

export type AttachFileInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
};

/** The file store of the env, or `files_not_configured`. */
export function requireFileStore(env: SessionEnv): NonNullable<SessionEnv["files"]> {
  if (env.files === null) {
    throw new SessionRefused(AiErrorCode.FilesNotConfigured, "no file store is mounted: attachments are refused");
  }
  return env.files;
}

/** Store the bytes and add the row. Refused by the session type's files policy: size, count of files, media type. */
export async function attachFile(env: SessionEnv, input: AttachFileInput): Promise<SessionFile> {
  const store = requireFileStore(env);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  const policy = filesPolicy(await sessionConfigOf(env, session));
  const mediaType = storedMediaType(input.mediaType, env.extractors);
  if (!filesAllow(policy, mediaType)) {
    throw new SessionRefused(AiErrorCode.FileUnsupported, `files of type ${mediaType} are not allowed in this session`, { mediaType });
  }
  if (input.data instanceof Uint8Array && input.data.byteLength > policy.maxBytes) {
    throw tooLarge(policy.maxBytes);
  }
  if ((await env.uow.sessionFiles.countBySession(session.id)) >= policy.maxPerSession) {
    throw new SessionRefused(AiErrorCode.FileLimitReached, `this session already has ${policy.maxPerSession} files`, { maxPerSession: policy.maxPerSession });
  }
  // the checks above only read: end that transaction, so the blob write holds no lease on the one connection
  await env.uow.commit();
  const blob = await store.put({ tenant: session.tenant, data: input.data, maxBytes: Math.min(policy.maxBytes, DEFAULT_FILE_MAX_BYTES) }).catch((error: unknown) => {
    throw error instanceof FileStoreError && error.code === "too_large" ? tooLarge(policy.maxBytes) : error;
  });
  const file = newSessionFile({
    tenant: session.tenant,
    sessionId: session.id,
    name: sanitizedFileName(input.name),
    mediaType,
    bytes: blob.bytes,
    sha256: blob.sha256,
    storeKey: blob.key,
    createdBy: input.caller.id,
    ingestState: ingestStateAtAttach(env, policy, mediaType),
  });
  await env.uow.sessionFiles.add(file);
  emitFileChanged(env, file, "attached");
  return file;
}

function tooLarge(maxBytes: number): SessionRefused {
  return new SessionRefused(AiErrorCode.FileTooLarge, `a file may hold at most ${maxBytes} bytes`, { maxBytes });
}

/**
 * The reference to put in a message for an attached file: its media type, its name and the `stored_file` source (the row's id and
 * hash). The only form a session stores for an attachment. A text or document file is named as such files must be (letters, digits,
 * single spaces, hyphens, brackets); the display name stays on the row. A file stored as `application/octet-stream` (a type no
 * model takes) has no reference: `file_unsupported`.
 */
export function fileRefOf(file: SessionFile): AiFile {
  try {
    return aiFileRefOf(file);
  } catch {
    throw new SessionRefused(AiErrorCode.FileUnsupported, `a file of type ${file.mediaType} cannot be sent to a model`, { mediaType: file.mediaType });
  }
}

export type ListSessionFilesInput = { readonly caller: AiCaller; readonly sessionId: string };

/** The live files of a session, oldest first. */
export async function listSessionFiles(env: SessionEnv, input: ListSessionFilesInput): Promise<SessionFile[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return await env.uow.sessionFiles.listBySession(session.id);
}

export type SessionFileInput = { readonly caller: AiCaller; readonly fileId: string };

/** A live file and its session, for a caller with the right to `action` the session; otherwise the file is not found. */
async function fileAndSession(env: SessionEnv, input: SessionFileInput, action: SessionAction): Promise<{ file: SessionFile; session: Session }> {
  const file = await env.uow.sessionFiles.get(input.fileId);
  if (file === null || file.deletedAt !== null) {
    throw notFound(input.fileId);
  }
  try {
    return { file, session: await loadSession(env, file.sessionId, input.caller, { action }) };
  } catch (error) {
    // a session the caller cannot see answers as a file that is not there
    throw error instanceof SessionNotFound ? notFound(input.fileId) : error;
  }
}

function notFound(fileId: string): SessionNotFound {
  return new SessionNotFound(AiErrorCode.FileNotFound, `no file ${fileId}`);
}

export async function getSessionFile(env: SessionEnv, input: SessionFileInput): Promise<SessionFile> {
  return (await fileAndSession(env, input, SessionAction.View)).file;
}

export type ReadSessionFileInput = SessionFileInput & { readonly range?: IFileRange };

export type ReadSessionFileOutput = { readonly file: SessionFile; readonly stream: ReadableStream<Uint8Array> };

/** The file and its bytes (or a range of them) as a stream. A row whose blob is gone is `file_not_found`, and logged. */
export async function readSessionFile(env: SessionEnv, input: ReadSessionFileInput): Promise<ReadSessionFileOutput> {
  const store = requireFileStore(env);
  const { file } = await fileAndSession(env, input, SessionAction.View);
  const stream = await store.get(file.tenant, file.storeKey, input.range);
  if (stream === null) {
    console.warn(`file ${file.id} of session ${file.sessionId} has no blob in the file store (${file.storeKey})`);
    throw notFound(file.id);
  }
  return { file, stream };
}

/** Remove the file from the session: the row is marked, the blob goes when nothing else references it (the collector). */
export async function deleteSessionFile(env: SessionEnv, input: SessionFileInput): Promise<void> {
  const { file } = await fileAndSession(env, input, SessionAction.Run);
  await env.uow.sessionFiles.markDeleted(file.id, env.clock.now());
  // the units are derived from the file: they and their vectors go with it
  await env.uow.sessionFileUnits.deleteForFile(file.id);
  emitFileChanged(env, file, "deleted");
}
