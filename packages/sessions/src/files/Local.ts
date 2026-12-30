import { link, lstat, mkdir, open, rename, rm, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import { newId } from "@agent-harness/core/Authoring";

import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "./FileStore";
import type { BlobCleanupProof, IFilePutInput, IFileRange, IFileStore, IStoredBlob, OwnedBlobDeleteResult } from "./FileStore";
import { blobKey, checkTenant, clampRange, digest, hashOfKey, limitOf } from "./Layout";

import { LocalPaths } from "./LocalPaths";
import { LocalBlobOwnership, LocalBlobPhase, type LocalBlobClaim, type LocalBlobRecord } from "./LocalOwnership";

class LocalBlobUncertain extends FileStoreError {
  constructor(cause: unknown) { super("store_failed", "local blob operation remains fenced: " + String(cause)); this.cause = cause; }
}

export interface LocalFileStoreOptions {
  readonly directory: string;
}

function extended(path: string): string {
  if (process.platform === "win32" && path.length >= 240 && !path.startsWith("\\\\?\\")) {
    return path.startsWith("\\\\") ? `\\\\?\\UNC\\${path.slice(2)}` : `\\\\?\\${path}`;
  }
  return path;
}

function missing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export class LocalFileStore implements IFileStore {
  readonly kind = "local";
  cleanupFailureSettled(error: unknown): boolean { return !(error instanceof LocalBlobUncertain); }
  private readonly root: string;
  private readonly ownership: LocalBlobOwnership;
  private readonly paths: LocalPaths;

  constructor(readonly options: LocalFileStoreOptions) {
    this.root = resolve(options.directory);
    this.ownership = new LocalBlobOwnership(this.root);
    this.paths = new LocalPaths(this.root);
  }

  cleanupWriteFailureSettled(error: unknown): boolean { return this.cleanupFailureSettled(error); }

  // Creation proof is issued only for a controlled immutable object whose
  // durable mapping and operation fence are shared by every LocalFileStore.
  async cleanupIdentity(create = false): Promise<string | null> {
    if (!(await this.paths.directory(this.root, create))) return null;
    try {
      const directory = await lstat(this.root, { bigint: true });
      if (!directory.isDirectory() || directory.isSymbolicLink() || directory.ino === 0n) return null;
      return JSON.stringify(["local", String(directory.dev), String(directory.ino), String(directory.birthtimeNs)]);
    } catch (error) { if (missing(error)) return null; throw error; }
  }

  private pathOf(tenant: string, sha256: string): string {
    return extended(join(this.root, tenant, sha256.slice(0, 2), sha256.slice(2, 4), sha256));
  }

  private async exists(path: string): Promise<boolean> { return await this.paths.file(path) !== null; }

  private slot(tenant: string, sha256: string): string {
    return JSON.stringify([tenant.toLowerCase().replace(/[. ]+$/, ""), sha256]);
  }

  private async operate<T>(tenant: string, sha256: string, work: (claim: LocalBlobClaim, identity: string) => Promise<{ state: LocalBlobRecord; value: T }>): Promise<T> {
    const identity = await this.cleanupIdentity(true);
    if (identity === null) throw new FileStoreError("store_failed", "local root identity is unverified");
    const claim = await this.ownership.acquire(this.slot(tenant, sha256));
    try {
      if (await this.cleanupIdentity() !== identity) throw new Error("local root changed after claiming ownership");
      const result = await work(claim, identity);
      if (await this.cleanupIdentity() !== identity) throw new Error("local root changed before acknowledgement");
      await this.ownership.finish(claim, result.state);
      return result.value;
    } catch (error) { throw new LocalBlobUncertain(error); }
  }

  private async readPath(tenant: string, sha256: string): Promise<string> {
    const legacy = this.pathOf(tenant, sha256);
    if (await this.exists(legacy)) return legacy;
    const state = await this.ownership.read(this.slot(tenant, sha256));
    if ((state.phase !== LocalBlobPhase.Owned && state.phase !== LocalBlobPhase.Retained) || state.object === null) return legacy;
    if (state.object.key !== blobKey(tenant, sha256)) return legacy;
    await this.objectDirectories(state.object.proof.objectId);
    const path = extended(this.ownership.objectPath(state.object.proof.objectId));
    const info = await lstat(path).catch(error => { if (missing(error)) return null; throw error; });
    if (info !== null && (!info.isFile() || info.isSymbolicLink())) throw new FileStoreError("store_failed", "local immutable object was replaced");
    return path;
  }

  private async objectDirectories(objectId: string): Promise<void> {
    for (const directory of [this.ownership.directory, this.ownership.objects, join(this.ownership.objects, objectId)]) {
      if (!(await this.paths.directory(directory))) throw new FileStoreError("store_failed", "local immutable object directory is missing");
    }
  }

  private async privateNamespace(objectId?: string, file?: string): Promise<boolean> {
    return this.paths.privateNamespace([this.ownership.directory, this.ownership.objects, join(this.root, ".tmp"), ...(objectId === undefined ? [] : [join(this.ownership.objects, objectId)])], file, join(this.ownership.directory, "ownership.sqlite"));
  }

  private async objectIdentity(path: string): Promise<string | null> {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink() || info.ino === 0n) return null;
    return JSON.stringify([String(info.dev), String(info.ino), String(info.birthtimeNs), String(info.mtimeNs), String(info.size)]);
  }

  async put(input: IFilePutInput): Promise<IStoredBlob> {
    checkTenant(input.tenant);
    const limit = limitOf(input, DEFAULT_FILE_MAX_BYTES);
    const tmpDirectory = extended(join(this.root, ".tmp"));
    const tmp = join(tmpDirectory, newId());
    let ownsTmp = false;
    try {
      await this.paths.directory(tmpDirectory, true);
      const handle = await open(tmp, "wx", 0o600);
      ownsTmp = true;
      let result: { readonly sha256: string; readonly bytes: number };
      try {
        result = await digest(input, limit, async (chunk) => {
          await handle.write(chunk);
        });
        await handle.sync();
      } finally {
        await handle.close();
      }
      const { sha256, bytes } = result;
      const key = blobKey(input.tenant, sha256);
      const target = this.pathOf(input.tenant, sha256);
      await this.paths.directory(join(target, ".."), true);
      await this.paths.file(target);
      return await this.operate<IStoredBlob>(input.tenant, sha256, async (claim, identity) => {
        const state = claim.record;
        await this.paths.directory(join(target, ".."), true);
        const mapping = state.phase === LocalBlobPhase.Empty ? null : state.object;
        const foreignKey = mapping !== null && mapping.key !== key;
        const existing = !foreignKey && (state.phase === LocalBlobPhase.Owned || state.phase === LocalBlobPhase.Retained) ? state.object : null;
        if (await this.exists(target)) return { state: foreignKey ? state : { phase: LocalBlobPhase.Retained, object: existing, reason: "unowned canonical file" }, value: { key, sha256, bytes, existed: true } };
        if (existing !== null) {
          await this.objectDirectories(existing.proof.objectId);
          const existingPath = extended(this.ownership.objectPath(existing.proof.objectId));
          if (!(await this.exists(existingPath))) throw new Error("mapped immutable object is missing; explicit recovery required");
          const physicalIdentity = await this.objectIdentity(existingPath);
          const admission = input.cleanupOwnership;
          const owned = await this.privateNamespace(existing.proof.objectId, existingPath) && physicalIdentity === existing.fileIdentity && state.phase === LocalBlobPhase.Owned && existing.key === key && existing.proof.backendIdentity === identity && admission?.authorityId === existing.proof.authorityId && admission?.generationId === existing.proof.generationId;
          return { state: owned ? state : { phase: LocalBlobPhase.Retained, object: existing, reason: "another authority, generation or uncoordinated writer admitted this object" }, value: { key, sha256, bytes, existed: true, ...(owned ? { cleanupProof: { ...existing.proof } } : {}) } };
        }
        const admission = input.cleanupOwnership;
        if (foreignKey || !(await this.privateNamespace()) || state.phase === LocalBlobPhase.Retained || admission === undefined || admission.authorityId === "" || admission.generationId === "" || !/^[A-Za-z0-9_~.-]+$/.test(input.tenant) || /[. ]$/.test(input.tenant)) {
          let existed = false;
          try { await link(tmp, target); } catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; existed = true; }
          return { state: foreignKey ? state : { phase: LocalBlobPhase.Retained, object: null, reason: "legacy or unprovable namespace ownership" }, value: { key, sha256, bytes, existed } };
        }
        const objectId = newId();
        await mkdir(extended(join(this.ownership.objects, objectId)), { mode: 0o700 });
        await this.objectDirectories(objectId);
        await link(tmp, extended(this.ownership.objectPath(objectId)));
        const objectPath = extended(this.ownership.objectPath(objectId));
        if (!(await this.privateNamespace(objectId, objectPath))) throw new Error("local immutable namespace permissions are unverified");
        const fileIdentity = await this.objectIdentity(objectPath);
        if (fileIdentity === null) throw new Error("local immutable file identity is unverified");
        const object = { key, bytes, fileIdentity, proof: { backendIdentity: identity, authorityId: admission.authorityId, generationId: admission.generationId, objectId } };
        return { state: { phase: LocalBlobPhase.Owned, object }, value: { key, sha256, bytes, existed: false, cleanupProof: { ...object.proof } } };
      });
    } catch (error) {
      if (error instanceof FileStoreError || error instanceof RangeError) {
        throw error;
      }
      throw new FileStoreError("store_failed", `local put failed: ${(error as Error).message}`);
    } finally {
      if (ownsTmp) await rm(tmp, { force: true }).catch(() => undefined);
    }
  }

  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    const path = await this.readPath(tenant, hashOfKey(tenant, key));
    let size: number;
    try {
      size = (await stat(path)).size;
    } catch (error) {
      if (missing(error)) {
        return null;
      }
      throw new FileStoreError("store_failed", `local get failed: ${(error as Error).message}`);
    }
    const { start, end } = clampRange(range, size);
    return Bun.file(path).slice(start, end).stream();
  }

  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    const path = await this.readPath(tenant, hashOfKey(tenant, key));
    try {
      return { bytes: (await stat(path)).size };
    } catch (error) {
      if (missing(error)) {
        return null;
      }
      throw new FileStoreError("store_failed", `local head failed: ${(error as Error).message}`);
    }
  }

  async deleteOwned(tenant: string, key: string, proof: BlobCleanupProof): Promise<OwnedBlobDeleteResult> {
    const sha256 = hashOfKey(tenant, key);
    if (await this.cleanupIdentity() !== proof.backendIdentity) return { kind: "retained", reason: "local directory identity changed" };
    try { await this.paths.file(this.pathOf(tenant, sha256)); }
    catch (error) {
      if (error instanceof FileStoreError && error.code === "invalid_key") return { kind: "retained", reason: "local canonical path is not physically contained" };
      throw error;
    }
    return this.operate<OwnedBlobDeleteResult>(tenant, sha256, async (claim, identity) => {
      const state = claim.record;
      const object = state.phase === LocalBlobPhase.Owned || state.phase === LocalBlobPhase.Deleted ? state.object : null;
      if (object === null) return { state, value: { kind: "retained", reason: "local generation or coordination authority is unverified" } };
      const held = object.proof;
      if (identity !== proof.backendIdentity || object.key !== key || held.backendIdentity !== proof.backendIdentity || held.authorityId !== proof.authorityId || held.generationId !== proof.generationId || held.objectId !== proof.objectId) return { state, value: { kind: "retained", reason: "local generation or coordination authority is unverified" } };
      if (await this.exists(this.pathOf(tenant, sha256))) return { state: { phase: LocalBlobPhase.Retained, object, reason: "canonical path contains an unowned replacement" }, value: { kind: "retained", reason: "canonical path contains an unowned replacement" } };
      if (state.phase === LocalBlobPhase.Deleted) return { state, value: { kind: "deleted", deleted: false } };
      await this.objectDirectories(proof.objectId);
      const path = extended(this.ownership.objectPath(proof.objectId));
      if (!(await this.privateNamespace(proof.objectId, path))) return { state, value: { kind: "retained", reason: "private namespace permissions cannot be verified on this platform" } };
      const retired = extended(join(this.ownership.objects, proof.objectId, claim.operationId));
      await this.paths.directory(retired, true);
      const detached = join(retired, "blob");
      try { await rename(path, detached); }
      catch (error) {
        if (!missing(error)) throw error;
        return { state: { phase: LocalBlobPhase.Retained, object, reason: "mapped immutable bytes are missing" }, value: { kind: "retained", reason: "mapped immutable bytes are missing" } };
      }
      // Detach atomically before verifying: no check-then-unlink of a reusable
      // name. This operation's exclusive quarantine name is never reused.
      if (await this.objectIdentity(detached) !== object.fileIdentity) {
        let restored = false;
        try { await link(detached, path); restored = true; } catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
        if (restored) {
          const source = await lstat(detached, { bigint: true });
          const target = await lstat(path, { bigint: true });
          if (source.ino !== 0n && source.ino === target.ino && source.dev === target.dev && source.nlink >= 2n && target.nlink >= 2n) await unlink(detached);
        }
        return { state: { phase: LocalBlobPhase.Retained, object, reason: "immutable physical object changed; replacement retained" }, value: { kind: "retained", reason: "immutable physical object changed; replacement retained" } };
      }
      await unlink(detached);
      return { state: { phase: LocalBlobPhase.Deleted, object }, value: { kind: "deleted", deleted: true } };
    });
  }

  async delete(tenant: string, key: string): Promise<boolean> {
    const sha256 = hashOfKey(tenant, key);
    await this.paths.file(this.pathOf(tenant, sha256));
    return this.operate<boolean>(tenant, sha256, async claim => {
      const state = claim.record;
      let deleted = false;
      const mapping = state.phase === LocalBlobPhase.Empty ? null : state.object;
      const foreignKey = mapping !== null && mapping.key !== key;
      await this.paths.file(this.pathOf(tenant, sha256));
      if (!foreignKey && (state.phase === LocalBlobPhase.Owned || state.phase === LocalBlobPhase.Retained) && state.object !== null) {
        await this.objectDirectories(state.object.proof.objectId);
        const path = extended(this.ownership.objectPath(state.object.proof.objectId));
        if (!(await this.privateNamespace(state.object.proof.objectId, path))) throw new FileStoreError("store_failed", "explicit mapped deletion requires verified private namespace permissions");
        try { await unlink(path); deleted = true; }
        catch (error) { if (!missing(error)) throw error; }
      }
      // Explicit low-level delete retains its existing delete-current-key contract.
      // Garbage collection exclusively uses deleteOwned above.
      try {
        await this.paths.file(this.pathOf(tenant, sha256));
        await unlink(this.pathOf(tenant, sha256)); deleted = true;
      } catch (error) { if (!missing(error)) throw error; }
      return { state: foreignKey ? state : { phase: LocalBlobPhase.Empty }, value: deleted };
    });
  }

  async presign(tenant: string, key: string, _options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key);
    return null;
  }
}
