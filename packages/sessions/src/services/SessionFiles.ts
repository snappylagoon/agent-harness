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
import { stageBlobBytes, registerBlobWriter, publishBlobWriter, settleBlobWriterFailure } from "./BlobOwnership";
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

export function requireFileStore(env: SessionEnv): NonNullable<SessionEnv["files"]> {
  if (env.files === null) {
    throw new SessionRefused(AiErrorCode.FilesNotConfigured, "no file store is mounted: attachments are refused");
  }
  return env.files;
}

export async function attachFile(env: SessionEnv, input: AttachFileInput): Promise<SessionFile> {
  const finish = env.beginCleanupActivity?.();
  try { return await attachOwnedFile(env, input); } finally { finish?.(); }
}

async function attachOwnedFile(env: SessionEnv, input: AttachFileInput): Promise<SessionFile> {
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
  await env.uow.commit();
  const staged = await stageBlobBytes({ tenant: session.tenant, data: input.data, maxBytes: Math.min(policy.maxBytes, DEFAULT_FILE_MAX_BYTES) }).catch((error: unknown) => {
    throw error instanceof FileStoreError && error.code === "too_large" ? tooLarge(policy.maxBytes) : error;
  });
  const write = await registerBlobWriter(env.uow, store, { tenant: session.tenant, data: staged.data, sha256: staged.sha256 }, "attachment:" + session.id);
  await env.uow.commit();
  const blob = await store.put({ tenant: session.tenant, data: staged.data, sha256: staged.sha256, maxBytes: Math.min(policy.maxBytes, DEFAULT_FILE_MAX_BYTES), cleanupOwnership: { authorityId: write.authorityId, generationId: write.generation } }).catch(async (error: unknown) => {
    await settleBlobWriterFailure(env.uow, write, { kind: "put_failed", error });
    throw error instanceof FileStoreError && error.code === "too_large" ? tooLarge(policy.maxBytes) : error;
  });
  try {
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
    await loadSession(env, session.id, input.caller, { action: SessionAction.Run });
    await env.uow.sessionFiles.add(file);
    await publishBlobWriter(env.uow, write, blob);
    emitFileChanged(env, file, "attached");
    return file;
  } catch (error) {
    try { await env.uow.rollback(); }
    catch (rollbackError) { throw new AggregateError([error, rollbackError], "attachment publication rollback is unconfirmed; writer remains fenced"); }
    await settleBlobWriterFailure(env.uow, write, { kind: "publication_rolled_back", result: blob });
    throw error;
  }
}

function tooLarge(maxBytes: number): SessionRefused {
  return new SessionRefused(AiErrorCode.FileTooLarge, `a file may hold at most ${maxBytes} bytes`, { maxBytes });
}

export function fileRefOf(file: SessionFile): AiFile {
  try {
    return aiFileRefOf(file);
  } catch {
    throw new SessionRefused(AiErrorCode.FileUnsupported, `a file of type ${file.mediaType} cannot be sent to a model`, { mediaType: file.mediaType });
  }
}

export type ListSessionFilesInput = { readonly caller: AiCaller; readonly sessionId: string };

export async function listSessionFiles(env: SessionEnv, input: ListSessionFilesInput): Promise<SessionFile[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return await env.uow.sessionFiles.listBySession(session.id);
}

export type SessionFileInput = { readonly caller: AiCaller; readonly fileId: string };

async function fileAndSession(env: SessionEnv, input: SessionFileInput, action: SessionAction): Promise<{ file: SessionFile; session: Session }> {
  const file = await env.uow.sessionFiles.get(input.fileId);
  if (file === null || file.deletedAt !== null) {
    throw notFound(input.fileId);
  }
  try {
    return { file, session: await loadSession(env, file.sessionId, input.caller, { action }) };
  } catch (error) {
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

export async function deleteSessionFile(env: SessionEnv, input: SessionFileInput): Promise<void> {
  const { file } = await fileAndSession(env, input, SessionAction.Run);
  await env.uow.sessionFiles.markDeleted(file.id, env.clock.now());
  await env.uow.sessionFileUnits.deleteForFile(file.id);
  emitFileChanged(env, file, "deleted");
}
