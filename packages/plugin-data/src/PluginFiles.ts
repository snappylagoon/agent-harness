import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { AiErrorCode } from "@agent-harness/core";
import type { PluginCollectionManifest } from "@agent-harness/core";
import { newPluginFile } from "@agent-harness/sessions";
import type { PluginFileRecord } from "@agent-harness/sessions";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "@agent-harness/sessions/files/FileStore";
import { blobKey } from "@agent-harness/sessions/files/Layout";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import type { IPluginDataRepository, PluginDataCollectionKey, PluginDataKey } from "@agent-harness/sessions/repositories/PluginData";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

import { quotaError } from "./Budget";

/** Where a file lives: the scope of its record. */
type Scope = { readonly kind: string; readonly id: string };

export type PluginFileInput = {
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
  readonly name: string;
  readonly mediaType: string;
  /** The SHA-256 (lower-case hex) the caller expects: another one refuses the put. */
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

/** What a presign names: the token verifies to this, never to more. */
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

const invalid = (message: string, detail: Readonly<Record<string, unknown>> = {}): SessionConflict =>
  new SessionConflict(AiErrorCode.InvalidInput, message, detail);

/** The store tenant of one collection: a blob key names the tenant, the plugin and the collection, so no plugin can name another's blob. */
export const scopedTenant = (tenant: string, plugin: string, collection: string): string => `${tenant}~${plugin}~${collection}`;

/** A blob that lost its last metadata row, waiting for the sweep (in memory: see docs/PLUGIN_DATA.md, "Files"). */
export type FileCandidate = PluginDataCollectionKey & { readonly sha256: string; readonly droppedAt: number };

/** The shared state of the file scope of one `DataService`: candidates for the sweep, reserved bytes, the presign secret. */
export class FileRuntime {
  readonly candidates = new Map<string, FileCandidate>();
  readonly reserved = new Map<string, number>();
  private readonly secret = randomBytes(32);

  constructor(
    readonly store: () => IFileStore | null,
    readonly now: () => number,
    readonly maxFileBytes: number | undefined,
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

  /** The target a token names, or null when it is forged, malformed or expired. */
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
  /** The repository of the record rows of the collection's tier (the file metadata rows are always in `uow.pluginData`). */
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

/**
 * The file scope of one collection handle. Bytes go to the `files` seam under a store tenant of their own (tenant, plugin and
 * collection); the metadata is one `plugin_files` row per (record, field, hash). Nothing here deletes a blob: a dropped hash goes
 * to the candidate list and the sweep (`sweepFiles`) is the only deleter.
 */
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

  /** Stores the bytes, then writes the metadata row in one unit of work. A non-`multiple` field keeps one file: the new one replaces the old row. */
  async put(recordId: string, field: string, scope: Scope, input: PluginFileInput): Promise<PluginFileMeta> {
    this.declared(field);
    const key = this.host.key(scope);
    const rule = this.host.manifest.file;
    const runtime = this.host.runtime;
    const mime = rule?.mime_types;
    if (mime !== undefined && !matches(mime, input.mediaType)) {
      throw invalid(`the media type ${JSON.stringify(input.mediaType)} is not allowed for ${JSON.stringify(field)}`, { mediaType: input.mediaType, allowed: mime });
    }
    const cap = Math.min(rule?.max_size ?? Number.POSITIVE_INFINITY, runtime.maxFileBytes ?? Number.POSITIVE_INFINITY);
    const known = input.data instanceof Uint8Array ? input.data.byteLength : null;
    if (known !== null && known > (rule?.max_size ?? Number.POSITIVE_INFINITY)) {
      throw invalid(`the file is ${known} bytes: the field ${JSON.stringify(field)} takes at most ${rule?.max_size}`, { bytes: known, maxSize: rule?.max_size });
    }
    const store = this.store();
    const bucket = `${key.tenant}|${key.plugin}|${key.collection}`;
    const reserve = known ?? (Number.isFinite(cap) ? cap : DEFAULT_FILE_MAX_BYTES);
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
      let blob;
      try {
        blob = await store.put({
          tenant: this.tenant(),
          data: input.data,
          ...(input.sha256 === undefined ? {} : { sha256: input.sha256 }),
          ...(Number.isFinite(cap) ? { maxBytes: cap } : {}),
        });
      } catch (error) {
        if (error instanceof FileStoreError) {
          throw invalid(`the file was refused: ${error.message}`, { reason: error.code });
        }
        throw error;
      }
      const row = newPluginFile({
        ...key,
        recordId,
        field,
        sha256: blob.sha256,
        bytes: blob.bytes,
        mediaType: input.mediaType,
        name: input.name,
      });
      const kept = await this.host.run(async (uow) => {
        if (rule?.multiple !== true) {
          for (const old of await uow.pluginData.listFiles(key, recordId, field)) {
            if (old.sha256 !== blob.sha256) {
              await uow.pluginData.deleteFile(key, recordId, field, old.sha256);
              runtime.drop(this.collectionKey(), old.sha256);
            }
          }
        }
        return await uow.pluginData.putFile(row);
      });
      runtime.keep(this.collectionKey(), blob.sha256);
      return metaOf(kept);
    } finally {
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

  /** The metadata and the bytes of a file (the newest of the field when `sha256` is left out), or null. */
  async get(recordId: string, field: string, scope: Scope, sha256?: string): Promise<{ readonly meta: PluginFileMeta; readonly stream: ReadableStream<Uint8Array> } | null> {
    const meta = await this.pick(recordId, field, scope, sha256);
    if (meta === null) {
      return null;
    }
    const tenant = this.tenant();
    const stream = await this.store().get(tenant, blobKey(tenant, meta.sha256));
    return stream === null ? null : { meta, stream };
  }

  /** Removes metadata rows only (one hash, or every file of the field); the blob stays for the sweep. How many rows went. */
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

  /** The metadata rows of a deleted record go with it, in the caller's unit; their blobs become candidates. */
  async dropRecord(uow: ISessionUnitOfWork, key: PluginDataKey, recordId: string): Promise<void> {
    for (const row of await uow.pluginData.listFiles(key, recordId)) {
      this.host.runtime.drop(this.collectionKey(), row.sha256);
    }
    await uow.pluginData.deleteFilesOfRecord(key, recordId);
  }

  /** A short-lived signed token for the file, and the store's own URL when it has one (S3). Verify it with `DataService.verifyPresign`. */
  async presign(recordId: string, field: string, scope: Scope, options: { readonly expiresSeconds?: number; readonly sha256?: string } = {}): Promise<PluginFilePresign | null> {
    const meta = await this.pick(recordId, field, scope, options.sha256);
    if (meta === null) {
      return null;
    }
    const seconds = Math.max(0.001, options.expiresSeconds ?? DEFAULT_PRESIGN_SECONDS);
    const tenant = this.tenant();
    const url = await this.store().presign(tenant, blobKey(tenant, meta.sha256), { expiresSeconds: Math.max(1, Math.ceil(seconds)) });
    const expiresAt = this.host.runtime.now() + seconds * 1000;
    const token = this.host.runtime.sign(
      { tenant: this.host.tenant(), plugin: this.host.plugin, collection: this.collection, recordId, field, sha256: meta.sha256, scope },
      expiresAt,
    );
    return { url, token, expiresAt };
  }
}

/**
 * The mark and sweep: the ONLY code that deletes a plugin blob. For each candidate older than `graceSeconds` it reads the
 * referenced hashes in its own short unit of work (closed before the delete), and deletes only a hash no metadata row names. A
 * candidate that became referenced again is dropped from the list and kept. Returns how many blobs went.
 */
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
    let referenced: boolean;
    try {
      referenced = (await uow.pluginData.referencedHashes(candidate)).has(candidate.sha256);
    } finally {
      await uow[Symbol.asyncDispose]();
    }
    runtime.candidates.delete(id);
    if (referenced) {
      continue;
    }
    const tenant = scopedTenant(candidate.tenant, candidate.plugin, candidate.collection);
    if (await store.delete(tenant, blobKey(tenant, candidate.sha256))) {
      removed += 1;
    }
  }
  return removed;
}
