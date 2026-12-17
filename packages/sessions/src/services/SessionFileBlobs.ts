/**
 * The life of a blob after its rows: `collectFileBlobs` (the garbage collector) and `releaseFileBlobs` (what a session deletion hands back).
 *
 * A blob is the tenant's and may be shared by rows of several sessions, so it goes only when no live row references it. Both
 * functions share one pass, in three steps so that no write is open across a store call:
 *
 * 1. read: re-check that no live row references the blob (`countRefs`);
 * 2. store: delete each blob (deleting what is not there is not an error, so a second run, or a second process, is harmless);
 * 3. write: purge the rows of the blobs that are gone (`purgeByBlob`), which the caller commits.
 *
 * A store failure leaves the blob and its rows for the next run and is reported in the result (and logged), never thrown for the
 * whole pass. Without a file store both do nothing.
 *
 * One race remains and is documented in docs/FILES.md: an attach of the same bytes that lands between the re-check and the delete
 * finds the blob (`existed`) and then loses it; its row reads as `file_not_found` until the file is attached again.
 */
import type { SessionFileBlob } from "../records";
import type { SessionEnv } from "./Support";

export type FileBlobFailure = { readonly tenant: string; readonly storeKey: string; readonly error: unknown };

export type FileBlobReport = {
  /** Blobs examined. */
  readonly examined: number;
  /** Blobs no live row references that the store no longer has (it deleted them, or they were gone already). */
  readonly released: number;
  /** Blobs a live row references again: left alone. */
  readonly kept: number;
  /** Rows removed with the released blobs. */
  readonly rowsPurged: number;
  /** Blobs the store could not delete: they stay, with their rows, for the next run. */
  readonly failed: readonly FileBlobFailure[];
};

const NOTHING: FileBlobReport = { examined: 0, released: 0, kept: 0, rowsPurged: 0, failed: [] };

export type CollectFileBlobsInput = { readonly limit: number };

/** Delete the blobs (at most `limit`) that no live row references, then their rows. Safe to run twice and from two processes. */
export async function collectFileBlobs(env: SessionEnv, input: CollectFileBlobsInput): Promise<FileBlobReport> {
  if (env.files === null) {
    return NOTHING;
  }
  return await dropBlobs(env, await env.uow.sessionFiles.unreferenced(input.limit));
}

/** After the unit that deleted a session has committed: delete the blobs `deleteSession` returned (`fileBlobs`) that no live row references. */
export async function releaseFileBlobs(env: SessionEnv, handles: readonly SessionFileBlob[]): Promise<FileBlobReport> {
  if (env.files === null || handles.length === 0) {
    return NOTHING;
  }
  return await dropBlobs(env, handles);
}

async function dropBlobs(env: SessionEnv, handles: readonly SessionFileBlob[]): Promise<FileBlobReport> {
  const store = env.files!;
  const files = env.uow.sessionFiles;
  const unused: SessionFileBlob[] = [];
  for (const blob of handles) {
    if ((await files.countRefs(blob.tenant, blob.sha256)) === 0) {
      unused.push(blob);
    }
  }
  // the reads above end their transaction before the blob deletes (slow file IO) hold the lease on the one connection
  await env.uow.commit();
  const gone: SessionFileBlob[] = [];
  const failed: FileBlobFailure[] = [];
  for (const blob of unused) {
    try {
      await store.delete(blob.tenant, blob.storeKey);
      gone.push(blob);
    } catch (error) {
      console.warn(`could not delete the blob ${blob.storeKey} of tenant ${blob.tenant}; it stays for the next run`, error);
      failed.push({ tenant: blob.tenant, storeKey: blob.storeKey, error });
    }
  }
  let rowsPurged = 0;
  for (const blob of gone) {
    rowsPurged += await files.purgeByBlob(blob.tenant, blob.storeKey);
  }
  return { examined: handles.length, released: gone.length, kept: handles.length - unused.length, rowsPurged, failed };
}
