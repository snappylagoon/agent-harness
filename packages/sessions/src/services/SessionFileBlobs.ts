import type { SessionFileBlob } from "../records";
import type { SessionEnv } from "./Support";

export type FileBlobFailure = { readonly tenant: string; readonly storeKey: string; readonly error: unknown };

export type FileBlobReport = {
  readonly examined: number;
  readonly released: number;
  readonly kept: number;
  readonly rowsPurged: number;
  readonly failed: readonly FileBlobFailure[];
};

const NOTHING: FileBlobReport = { examined: 0, released: 0, kept: 0, rowsPurged: 0, failed: [] };

export type CollectFileBlobsInput = { readonly limit: number };

export async function collectFileBlobs(env: SessionEnv, input: CollectFileBlobsInput): Promise<FileBlobReport> {
  if (env.files === null) {
    return NOTHING;
  }
  return await dropBlobs(env, await env.uow.sessionFiles.unreferenced(input.limit));
}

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
