import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AiErrorCode } from "@agent-harness/plugin-sdk";
import type {
  PluginCollectionManifest,
  PluginFileRecord,
  IPluginDataRepository,
  PluginDataKey,
  ISessionUnitOfWork,
  PluginDataCollectionKey,
  IFileStore,
  SessionConflict,
} from "@agent-harness/plugin-sdk";
import { dataBindings } from "./HostBindings";
import { quotaError } from "./Budget";

type Scope = { readonly kind: string; readonly id: string };

export type PluginFileInput = {
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
  readonly name: string;
  readonly mediaType: string;
  readonly sha256?: string;
};

export type PluginFileMeta = {
  readonly recordId: string;
  readonly field: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mediaType: string;
  readonly name: string;
};

export type PluginFileTarget = {
  readonly tenant: string;
  readonly plugin: string;
  readonly collection: string;
  readonly recordId: string;
  readonly field: string;
  readonly sha256: string;
  readonly scope: Scope;
};

export type PluginFilePresign = { readonly url: string | null; readonly token: string; readonly expiresAt: number };

const DEFAULT_PRESIGN_SECONDS = 300;

const invalid = (message: string, detail: Readonly<Record<string, unknown>> = {}, code: string = AiErrorCode.InvalidInput): SessionConflict =>
  new (dataBindings().SessionConflict)(code, message, detail);

export const scopedTenant = (tenant: string, plugin: string, collection: string): string => `${tenant}~${plugin}~${collection}`;

export type FileCandidate = PluginDataCollectionKey & { readonly sha256: string; readonly droppedAt: number };

export class FileRuntime {
  readonly candidates = new Map<string, FileCandidate>();
  readonly reserved = new Map<string, number>();
  private readonly secret = randomBytes(32);

  constructor(
    readonly store: () => IFileStore | null,
    readonly now: () => number,
    readonly maxFileBytes: number | undefined,
    readonly beginCleanupActivity: () => () => void = () => () => undefined,
  ) {}

  drop(key: PluginDataCollectionKey, sha256: string): void {
    this.candidates.set(`${key.tenant}|${key.plugin}|${key.collection}|${sha256}`, {
      tenant: key.tenant,
      plugin: key.plugin,
      collection: key.collection,
      sha256,
      droppedAt: this.now(),
    });
  }

  keep(key: PluginDataCollectionKey, sha256: string): void {
    this.candidates.delete(`${key.tenant}|${key.plugin}|${key.collection}|${sha256}`);
  }

  sign(target: PluginFileTarget, expiresAt: number): string {
    const body = Buffer.from(JSON.stringify({ ...target, e: expiresAt })).toString("base64url");
    return `${body}.${createHmac("sha256", this.secret).update(body).digest("base64url")}`;
  }

  verify(token: string): PluginFileTarget | null {
    const [body, mac, extra] = typeof token === "string" ? token.split(".") : [];
    if (body === undefined || mac === undefined || extra !== undefined) {
      return null;
    }
    const expected = createHmac("sha256", this.secret).update(body).digest();
    const given = Buffer.from(mac, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return null;
    }
    try {
      const { e, ...target } = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PluginFileTarget & { e: number };
      return typeof e === "number" && e > this.now() ? target : null;
    } catch {
      return null;
    }
  }
}

export interface PluginFilesHost {
  readonly plugin: string;
  readonly manifest: PluginCollectionManifest;
  readonly runtime: FileRuntime;
  readonly tenant: () => string;
  readonly key: (scope: Scope) => PluginDataKey;
  readonly run: <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>;
  readonly records: (uow: ISessionUnitOfWork) => Pick<IPluginDataRepository, "get">;
}

const matches = (allowed: readonly string[], mediaType: string): boolean => {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return allowed.some((entry) => {
    const one = entry.toLowerCase();
    return one.endsWith("/*") ? type.startsWith(one.slice(0, -1)) : type === one;
  });
};

const metaOf = (row: PluginFileRecord): PluginFileMeta => ({
  recordId: row.recordId,
  field: row.field,
  sha256: row.sha256,
  bytes: row.bytes,
  mediaType: row.mediaType,
  name: row.name,
});

export class PluginFiles {
  constructor(private readonly host: PluginFilesHost) {}

  private get collection(): string {
    return this.host.manifest.name;
  }

  private store(): IFileStore {
    const store = this.host.runtime.store();
    if (store === null) {
      throw invalid("no files seam mounted: add a `files` row to the plugins file");
    }
    return store;
  }

  private tenant(): string {
    return scopedTenant(this.host.tenant(), this.host.plugin, this.collection);
  }

  private collectionKey(): PluginDataCollectionKey {
    return { tenant: this.host.tenant(), plugin: this.host.plugin, collection: this.collection };
  }

  private declared(field: string): void {
    if (this.host.manifest.fields?.[field]?.type !== "file") {
      throw invalid(`the field ${JSON.stringify(field)} is not a declared field of type file`, { field });
    }
  }

  async put(recordId: string, field: string, scope: Scope, input: PluginFileInput): Promise<PluginFileMeta> {
    this.declared(field);
    const key = this.host.key(scope);
    const rule = this.host.manifest.file;
    const runtime = this.host.runtime;
    const mime = rule?.mime_types;
    if (mime !== undefined && !matches(mime, input.mediaType)) {
      throw invalid(`the media type ${JSON.stringify(input.mediaType)} is not allowed for ${JSON.stringify(field)}`, { mediaType: input.mediaType, allowed: mime }, AiErrorCode.FileUnsupported);
    }
    const cap = Math.min(rule?.max_size ?? Number.POSITIVE_INFINITY, runtime.maxFileBytes ?? Number.POSITIVE_INFINITY);
    const known = input.data instanceof Uint8Array ? input.data.byteLength : null;
    if (known !== null && known > (rule?.max_size ?? Number.POSITIVE_INFINITY)) {
      throw invalid(`the file is ${known} bytes: the field ${JSON.stringify(field)} takes at most ${rule?.max_size}`, { bytes: known, maxSize: rule?.max_size }, AiErrorCode.FileTooLarge);
    }
    const store = this.store();
    const bucket = `${key.tenant}|${key.plugin}|${key.collection}`;
    const reserve = known ?? (Number.isFinite(cap) ? cap : dataBindings().DEFAULT_FILE_MAX_BYTES);
    const finishCleanup = runtime.beginCleanupActivity();
    runtime.reserved.set(bucket, (runtime.reserved.get(bucket) ?? 0) + reserve);
    try {
      await this.host.run(async (uow) => {
        if ((await this.host.records(uow).get(key, recordId)) === null) {
          throw invalid(`no live record ${JSON.stringify(recordId)} in that scope`, { id: recordId });
        }
        if (runtime.maxFileBytes !== undefined) {
          const used = (await uow.pluginData.fileUsage(this.collectionKey())).bytes;
          const held = runtime.reserved.get(bucket) ?? 0;
          if (used + held > runtime.maxFileBytes) {
            throw quotaError(this.host.plugin, this.collection, { what: "bytes", limit: runtime.maxFileBytes, used: used + held - reserve });
          }
        }
      });
      const staged = await dataBindings().stageBlobBytes({ tenant: this.tenant(), data: input.data, sha256: input.sha256, maxBytes: Number.isFinite(cap) ? cap : dataBindings().DEFAULT_FILE_MAX_BYTES }).catch((error: unknown) => {
        if (error instanceof dataBindings().FileStoreError) throw invalid(`the file was refused: ${error.message}`, { reason: error.code }, error.code === "too_large" ? AiErrorCode.FileTooLarge : AiErrorCode.InvalidInput);
        throw error;
      });
      const write = await this.host.run(uow => dataBindings().registerBlobWriter(uow, store, { tenant: this.tenant(), data: staged.data, sha256: staged.sha256 }, "plugin-file:" + recordId));
      let blob;
      try {
        blob = await store.put({
          tenant: this.tenant(),
          data: staged.data,
          cleanupOwnership: { authorityId: write.authorityId, generationId: write.generation },
          ...(input.sha256 === undefined ? {} : { sha256: input.sha256 }),
          ...(Number.isFinite(cap) ? { maxBytes: cap } : {}),
        });
      } catch (error) {
        await this.host.run(uow => dataBindings().settleBlobWriterFailure(uow, write, { kind: "put_failed", error }));
        if (error instanceof dataBindings().FileStoreError) {
          throw invalid(`the file was refused: ${error.message}`, { reason: error.code }, error.code === "too_large" ? AiErrorCode.FileTooLarge : AiErrorCode.InvalidInput);
        }
        throw error;
      }
      const row = dataBindings().newPluginFile({
        ...key,
        recordId,
        field,
        sha256: blob.sha256,
        bytes: blob.bytes,
        mediaType: input.mediaType,
        name: input.name,
      });
      const publication = await this.host.run(async (uow) => {
        try {
          if (rule?.multiple !== true) {
            for (const old of await uow.pluginData.listFiles(key, recordId, field)) {
              if (old.sha256 !== blob.sha256) {
                await uow.pluginData.deleteFile(key, recordId, field, old.sha256);
                runtime.drop(this.collectionKey(), old.sha256);
              }
            }
          }
          if (this.store() !== store || (await this.host.records(uow).get(key, recordId)) === null) throw invalid("plugin file owner changed during put");
          const published = await uow.pluginData.putFile(row);
          await dataBindings().publishBlobWriter(uow, write, blob);
          return { kind: "published" as const, record: published };
        } catch (error) {
          try { await uow.rollback(); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], "plugin file publication rollback is unconfirmed; writer remains fenced"); }
          return { kind: "rolled_back" as const, error };
        }
      });
      if (publication.kind === "rolled_back") {
        await this.host.run(uow => dataBindings().settleBlobWriterFailure(uow, write, { kind: "publication_rolled_back", result: blob }));
        throw publication.error;
      }
      const kept = publication.record;
      runtime.keep(this.collectionKey(), blob.sha256);
      return metaOf(kept);
    } finally {
      finishCleanup();
      const left = (runtime.reserved.get(bucket) ?? 0) - reserve;
      if (left > 0) {
        runtime.reserved.set(bucket, left);
      } else {
        runtime.reserved.delete(bucket);
      }
    }
  }

  async list(recordId: string, field: string | undefined, scope: Scope): Promise<readonly PluginFileMeta[]> {
    if (field !== undefined) {
      this.declared(field);
    }
    const key = this.host.key(scope);
    return (await this.host.run(async (uow) => await uow.pluginData.listFiles(key, recordId, field))).map(metaOf);
  }

  private async pick(recordId: string, field: string, scope: Scope, sha256: string | undefined): Promise<PluginFileMeta | null> {
    const rows = await this.list(recordId, field, scope);
    return (sha256 === undefined ? rows[rows.length - 1] : rows.find((row) => row.sha256 === sha256)) ?? null;
  }

  async get(recordId: string, field: string, scope: Scope, sha256?: string): Promise<{ readonly meta: PluginFileMeta; readonly stream: ReadableStream<Uint8Array> } | null> {
    const meta = await this.pick(recordId, field, scope, sha256);
    if (meta === null) {
      return null;
    }
    const tenant = this.tenant();
    const stream = await this.store().get(tenant, dataBindings().blobKey(tenant, meta.sha256));
    return stream === null ? null : { meta, stream };
  }

  async delete(recordId: string, field: string, scope: Scope, sha256?: string): Promise<number> {
    const key = this.host.key(scope);
    const rows = (await this.list(recordId, field, scope)).filter((row) => sha256 === undefined || row.sha256 === sha256);
    let removed = 0;
    await this.host.run(async (uow) => {
      for (const row of rows) {
        if (await uow.pluginData.deleteFile(key, recordId, field, row.sha256)) {
          removed += 1;
          this.host.runtime.drop(this.collectionKey(), row.sha256);
        }
      }
    });
    return removed;
  }

  async dropRecord(uow: ISessionUnitOfWork, key: PluginDataKey, recordId: string): Promise<void> {
    for (const row of await uow.pluginData.listFiles(key, recordId)) {
      this.host.runtime.drop(this.collectionKey(), row.sha256);
    }
    await uow.pluginData.deleteFilesOfRecord(key, recordId);
  }

  async presign(recordId: string, field: string, scope: Scope, options: { readonly expiresSeconds?: number; readonly sha256?: string } = {}): Promise<PluginFilePresign | null> {
    const meta = await this.pick(recordId, field, scope, options.sha256);
    if (meta === null) {
      return null;
    }
    const seconds = Math.max(0.001, options.expiresSeconds ?? DEFAULT_PRESIGN_SECONDS);
    const tenant = this.tenant();
    const url = await this.store().presign(tenant, dataBindings().blobKey(tenant, meta.sha256), { expiresSeconds: Math.max(1, Math.ceil(seconds)) });
    const expiresAt = this.host.runtime.now() + seconds * 1000;
    const token = this.host.runtime.sign(
      { tenant: this.host.tenant(), plugin: this.host.plugin, collection: this.collection, recordId, field, sha256: meta.sha256, scope },
      expiresAt,
    );
    return { url, token, expiresAt };
  }
}

export async function sweepFiles(
  runtime: FileRuntime,
  open: () => Promise<ISessionUnitOfWork>,
  options: { readonly graceSeconds: number },
): Promise<number> {
  const store = runtime.store();
  if (store === null) {
    return 0;
  }
  const cutoff = runtime.now() - options.graceSeconds * 1000;
  let removed = 0;
  for (const [id, candidate] of [...runtime.candidates]) {
    if (candidate.droppedAt > cutoff) {
      continue;
    }
    const uow = await open();
    try {
      const tenant = scopedTenant(candidate.tenant, candidate.plugin, candidate.collection);
      const report = await dataBindings().collectOwnedFileBlobs(uow, store, { limit: 1, handles: [{ tenant, sha256: candidate.sha256, storeKey: dataBindings().blobKey(tenant, candidate.sha256) }] }, runtime.now());
      await uow.commit();
      removed += report.released;
      if (report.released > 0) runtime.candidates.delete(id);
    } finally { await uow[Symbol.asyncDispose](); }
  }
  return removed;
}
