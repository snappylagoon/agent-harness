import { afterAll, describe, setDefaultTimeout } from "bun:test";

import { S3FileStore } from "@agent-harness/sessions/files/S3";
import { minioServer } from "../db/MinIO";
import { fileStoreRules } from "./FileStoreContract";

// The S3 adapter runs the same contract against a real S3 compatible server (MinIO) in Docker, or S3_TEST_URL. Without either the
// tests are skipped, so a machine with no Docker stays green.
// Every call goes to a container over HTTP; six parallel puts on a loaded machine pass bun's 5 s default. The ceiling still catches a hang.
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
