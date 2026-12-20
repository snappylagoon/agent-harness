import { afterAll, describe, setDefaultTimeout } from "bun:test";

import { S3FileStore } from "@agent-harness/sessions/files/S3";
import { minioServer } from "../db/MinIO";
import { fileStoreRules } from "./FileStoreContract";

setDefaultTimeout(60_000);
const server = await minioServer();
afterAll(async () => await server?.stop());
if (server === null) {
  console.warn("S3 file store: skipped, Docker is not reachable (set S3_TEST_URL=http://access:secret@host:port/bucket to run it)");
}

describe.skipIf(server === null)("the s3 file store", () => {
  fileStoreRules("s3", async () => ({
    store: new S3FileStore({
      bucket: server!.bucket,
      endpoint: server!.endpoint,
      region: "us-east-1",
      accessKeyId: server!.accessKeyId,
      secretAccessKey: server!.secretAccessKey,
      prefix: "t/",
    }),
    presigns: true,
  }));
});
