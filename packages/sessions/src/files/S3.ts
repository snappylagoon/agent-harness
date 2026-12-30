import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "./FileStore";
import type { BlobCleanupProof, OwnedBlobDeleteResult, IFilePutInput, IFileRange, IFileStore, IStoredBlob } from "./FileStore";
import { blobKey, clampRange, collect, hashOfKey, limitOf } from "./Layout";

import { S3Requests, s3Failure, s3NotCompleted } from "./S3Requests";
import { S3BlobOwnership, S3BlobPhase, sameS3Proof, s3Version } from "./S3Ownership";

export interface S3FileStoreOptions {
  readonly bucket: string;
  readonly endpoint?: string;
  readonly region?: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  readonly sessionToken?: string;
  readonly credentials?: () => Promise<{ readonly accessKeyId?: string; readonly secretAccessKey?: string; readonly sessionToken?: string }>;
  readonly prefix?: string;
}

function notFound(error: unknown): boolean {
  const e = error as { code?: string; name?: string; status?: number };
  return e.code === "NoSuchKey" || e.code === "ENOENT" || e.code === "NotFound" || e.name === "NoSuchKey" || e.name === "NotFound" || e.status === 404;
}

const NativeOutcome = { NotStarted: "not_started", Uncertain: "uncertain", NotCompleted: "not_completed", Completed: "completed" } as const;
const CLAIM_ATTEMPTS = 8;
const validPrefix = (prefix: string): boolean => prefix === "" || prefix.endsWith("/") && prefix.slice(0, -1).split("/").every(part => /^[A-Za-z0-9_~.-]+$/.test(part) && ![".", "..", ".blob-ownership"].includes(part));
class S3OperationFailure extends FileStoreError {
  constructor(action: string, error: unknown, readonly settled: boolean) {
    super(error instanceof FileStoreError ? error.code : "store_failed", `s3 ${action} failed: ${(error as Error).message}`);
    (this as { cause?: unknown }).cause = error;
  }
}
function failed(action: string, error: unknown, settled = false): FileStoreError {
  return new S3OperationFailure(action, error, settled);
}

export class S3FileStore implements IFileStore {
  readonly kind = "s3";
  private built: Promise<Bun.S3Client> | undefined;
  private readonly prefix: string;
  private readonly requests: S3Requests;

  constructor(readonly options: S3FileStoreOptions) {
    this.prefix = options.prefix ?? "";
    this.requests = new S3Requests(options);
  }

  cleanupFailureSettled(error: unknown): boolean {
    return error instanceof S3OperationFailure && error.settled;
  }

  cleanupWriteFailureSettled(error: unknown): boolean { return this.cleanupFailureSettled(error); }

  // Namespace identity is nonsecret. Only PUT receipts plus the durable S3 CAS fence
  // authorize version-specific cleanup; legacy/null versions are retained.
  async cleanupIdentity(): Promise<string | null> {
    if (!validPrefix(this.prefix)) return null;
    if (this.options.endpoint === undefined && this.options.region === undefined) return null;
    try {
      const endpoint = new URL(this.options.endpoint ?? process.env["S3_ENDPOINT"] ?? process.env["AWS_ENDPOINT"] ?? "https://s3." + this.options.region + ".amazonaws.com");
      if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || (endpoint.pathname !== "/" && endpoint.pathname !== "")) return null;
      const namespace = endpoint.href.endsWith("/") ? endpoint.href.slice(0, -1) : endpoint.href;
      return JSON.stringify(["s3", namespace, this.options.bucket, this.prefix]);
    } catch { return null; }
  }

  private client(): Promise<Bun.S3Client> {
    this.built ??= this.build().catch((error: unknown) => {
      this.built = undefined;
      throw error;
    });
    return this.built;
  }

  private async build(): Promise<Bun.S3Client> {
    const options = this.options;
    const late = options.credentials === undefined ? {} : await options.credentials();
    const accessKeyId = options.accessKeyId ?? late.accessKeyId;
    const secretAccessKey = options.secretAccessKey ?? late.secretAccessKey;
    const sessionToken = options.sessionToken ?? late.sessionToken;
    return new Bun.S3Client({
      bucket: options.bucket,
      ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
      ...(options.region === undefined ? {} : { region: options.region }),
      ...(accessKeyId === undefined ? {} : { accessKeyId }),
      ...(secretAccessKey === undefined ? {} : { secretAccessKey }),
      ...(sessionToken === undefined ? {} : { sessionToken }),
    });
  }

  private assertPrefix(): void {
    if (!validPrefix(this.prefix)) throw new FileStoreError("store_failed", "s3 prefix must be empty or unambiguous slash-delimited URL-safe segments");
  }
  private name(key: string): string {
    this.assertPrefix();
    return `${this.prefix}${key}`;
  }

  private async size(name: string): Promise<number | null> {
    try {
      return (await (await this.client()).file(name).stat()).size;
    } catch (error) {
      if (notFound(error)) {
        return null;
      }
      throw failed("stat", error);
    }
  }

  async put(input: IFilePutInput): Promise<IStoredBlob> {
    let outcome: typeof NativeOutcome[keyof typeof NativeOutcome] = NativeOutcome.NotStarted;
    try {
      this.assertPrefix();
      blobKey(input.tenant, "0".repeat(64));
      const { data, sha256, bytes } = await collect(input, limitOf(input, DEFAULT_FILE_MAX_BYTES));
      const key = blobKey(input.tenant, sha256);
      const name = this.name(key);
      const ownership = new S3BlobOwnership(this.requests, this.name(`.blob-ownership/${key}`));
      const identity = await this.cleanupIdentity();
      const admission = input.cleanupOwnership;
      for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
        const claim = await ownership.read();
        const phase = claim?.state.phase;
        if (phase === S3BlobPhase.Writing || phase === S3BlobPhase.Deleting) {
          if (attempt === CLAIM_ATTEMPTS - 1) throw new FileStoreError("store_failed", "s3 object operation is unsettled; bounded claim retry exhausted");
          await new Promise(resolve => setTimeout(resolve, Math.min(10 * 2 ** attempt, 100)));
          continue; // Never steal or expire another operation's claim.
        }
        const current = await this.requests.request("HEAD", name);
        await current.body?.cancel();
        if (!current.ok && current.status !== 404) throw s3Failure(current);
        const exists = current.ok;
        if (claim?.state.phase === S3BlobPhase.Owned && exists && current.headers.get("x-amz-version-id") === claim.state.proof.objectId && identity === claim.state.proof.backendIdentity && admission?.authorityId === claim.state.proof.authorityId && admission?.generationId === claim.state.proof.generationId) {
          // Reuse only the proof captured from the original PUT, never HEAD evidence.
          return { key, sha256, bytes, existed: true, cleanupProof: { ...claim.state.proof } };
        }
        const canOwn = !exists && identity !== null && admission !== undefined && admission.authorityId !== "" && admission.generationId !== "" && (claim === null || phase === S3BlobPhase.Deleted);
        const changed = await ownership.change(claim, { phase: canOwn ? S3BlobPhase.Writing : S3BlobPhase.Retained });
        if (changed === null) continue;
        if (exists) return { key, sha256, bytes, existed: true };
        // Exclusive creation cannot overwrite an object that appeared after HEAD.
        outcome = NativeOutcome.Uncertain;
        let uploaded: Response;
        try {
          uploaded = await this.requests.request("PUT", name, { body: data, headers: { "if-none-match": "*" } });
          if (!uploaded.ok && uploaded.status !== 412) {
            await uploaded.body?.cancel().catch(() => undefined);
            throw s3Failure(uploaded);
          }
        } catch (error) {
          if (s3NotCompleted(error)) {
            // Restore only the exact claim we installed, never a competing revision.
            if (await ownership.change(changed, claim?.state ?? { phase: S3BlobPhase.Deleted }) === null) throw new FileStoreError("store_failed", "s3 upload recovery lost its claim ETag");
            outcome = NativeOutcome.NotCompleted;
          }
          throw error;
        }
        outcome = NativeOutcome.Completed;
        // The successful PUT response is the ONLY source of an owned version ID.
        const version = uploaded.headers.get("x-amz-version-id");
        await uploaded.body?.cancel();
        if (uploaded.status === 412) {
          if (canOwn && await ownership.change(changed, { phase: S3BlobPhase.Retained }) === null) throw new FileStoreError("store_failed", "s3 ownership settlement raced");
          return { key, sha256, bytes, existed: true };
        }
        if (!uploaded.ok) throw s3Failure(uploaded);
        const cleanupProof: BlobCleanupProof | undefined = canOwn && s3Version(version) ? { backendIdentity: identity!, authorityId: admission!.authorityId, generationId: admission!.generationId, objectId: version } : undefined;
        if (canOwn && await ownership.change(changed, cleanupProof === undefined ? { phase: S3BlobPhase.Retained } : { phase: S3BlobPhase.Owned, proof: cleanupProof }) === null) throw new FileStoreError("store_failed", "s3 ownership settlement raced");
        return { key, sha256, bytes, existed: false, ...(cleanupProof === undefined ? {} : { cleanupProof }) };
      }
      throw new FileStoreError("store_failed", "s3 ownership contention exceeded its bound");
    } catch (error) { throw failed("put", error, outcome === NativeOutcome.NotStarted || outcome === NativeOutcome.NotCompleted); }
  }

  async deleteOwned(tenant: string, key: string, proof: BlobCleanupProof): Promise<OwnedBlobDeleteResult> {
    hashOfKey(tenant, key);
    const retained = { kind: "retained", reason: "s3 exact version/authority ownership is unverified" } as const;
    if (!s3Version(proof.objectId) || proof.authorityId === "" || proof.generationId === "" || proof.backendIdentity !== await this.cleanupIdentity()) return retained;
    const ownership = new S3BlobOwnership(this.requests, this.name(`.blob-ownership/${key}`));
    let outcome: typeof NativeOutcome[keyof typeof NativeOutcome] = NativeOutcome.NotStarted;
    try {
      const claim = await ownership.read();
      if (claim?.state.phase !== S3BlobPhase.Owned || !sameS3Proof(claim.state.proof, proof)) return retained;
      // CAS fences same/foreign database writers before any native deletion starts.
      const deleting = await ownership.change(claim, { phase: S3BlobPhase.Deleting, proof });
      if (deleting === null) return retained;
      outcome = NativeOutcome.Uncertain;
      let response: Response;
      try {
        response = await this.requests.request("DELETE", this.name(key), { query: { versionId: proof.objectId } });
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok && response.status !== 404) throw s3Failure(response);
      } catch (error) {
        if (s3NotCompleted(error)) {
          if (await ownership.change(deleting, claim.state) === null) throw new FileStoreError("store_failed", "s3 delete recovery lost its claim ETag");
          outcome = NativeOutcome.NotCompleted;
        }
        throw error;
      }
      outcome = NativeOutcome.Completed;
      if (await ownership.change(deleting, { phase: S3BlobPhase.Deleted }) === null) throw new FileStoreError("store_failed", "s3 deletion acknowledgement raced");
      return { kind: "deleted", deleted: response.status !== 404 };
    } catch (error) { throw failed("delete owned", error, outcome === NativeOutcome.NotStarted || outcome === NativeOutcome.NotCompleted); }
  }

  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    const size = await this.size(name);
    if (size === null) {
      return null;
    }
    const { start, end } = clampRange(range, size);
    if (start === 0 && end === size) {
      return (await this.client()).file(name).stream();
    }
    if (start === end) {
      return new Blob([]).stream();
    }
    return (await this.client()).file(name).slice(start, end).stream();
  }

  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    hashOfKey(tenant, key);
    const size = await this.size(this.name(key));
    return size === null ? null : { bytes: size };
  }

  async delete(tenant: string, key: string): Promise<boolean> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    if ((await this.size(name)) === null) {
      return false;
    }
    try {
      await (await this.client()).delete(name);
    } catch (error) {
      if (notFound(error)) {
        return false;
      }
      throw failed("delete", error);
    }
    return true;
  }

  async presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    if ((await this.size(name)) === null) {
      return null;
    }
    try {
      return (await this.client()).presign(name, { expiresIn: options.expiresSeconds, method: "GET" });
    } catch (error) {
      throw failed("presign", error);
    }
  }
}
