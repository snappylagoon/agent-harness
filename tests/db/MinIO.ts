import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { S3Requests, s3Failure } from "@agent-harness/sessions/files/S3Requests";
import { createServer } from "node:net";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

export type MinioServer = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly image: string;
  readonly stop: () => Promise<void>;
};

const BUCKET = "files-test";
const ACCESS = "files-test-access";
const SECRET = "files-test-secret-key";
const READY_MS = 60_000;

type Recipe = {
  readonly image: string;
  readonly port: number;
  readonly env: readonly string[];
  readonly command: readonly string[];
  readonly after?: readonly string[];
  readonly health: string;
};

const RECIPES: readonly Recipe[] = [
  {
    image: "minio/minio:latest",
    port: 9000,
    env: [`MINIO_ROOT_USER=${ACCESS}`, `MINIO_ROOT_PASSWORD=${SECRET}`],
    command: ["server", "/data"],
    after: ["mkdir", "-p", `/data/${BUCKET}`],
    health: "/minio/health/live",
  },
  {
    image: "adobe/s3mock:latest",
    port: 9090,
    env: [`COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS=${BUCKET}`],
    command: [],
    health: "/",
  },
];

function dockerPrefix(): readonly string[] | null {
  for (const prefix of [["docker"], ["wsl", "docker"]] as const) {
    const [command, ...front] = prefix;
    if (spawnSync(command as string, [...front, "version", "--format", "{{.Server.Version}}"], { encoding: "utf8", timeout: 30_000 }).status === 0) {
      return prefix;
    }
  }
  return null;
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function healthy(url: string): Promise<void> {
  const until = Date.now() + READY_MS;
  for (;;) {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (answer.status < 500) {
        return;
      }
    } catch {
    }
    if (Date.now() > until) {
      console.error(`STALE: the S3 test server did not answer ${url} within ${READY_MS / 1000}s`);
      throw new Error("S3 test server not ready");
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

let started: Promise<MinioServer | null> | null = null;
let holders = 0;

export async function minioServer(): Promise<MinioServer | null> {
  const server = await sharedServer();
  if (server === null) {
    return null;
  }
  holders += 1;
  let stopped = false;
  return {
    ...server,
    stop: async () => {
      if (!stopped) {
        stopped = true;
        holders -= 1;
        if (holders === 0) {
          started = null;
          await server.stop();
        }
      }
    },
  };
}

function sharedServer(): Promise<MinioServer | null> {
  started ??= (async () => {
    const given = process.env["S3_TEST_URL"];
    if (given !== undefined && given !== "") {
      const url = new URL(given);
      return {
        endpoint: `${url.protocol}//${url.host}`,
        bucket: url.pathname.replace(/^\//, ""),
        accessKeyId: decodeURIComponent(url.username),
        secretAccessKey: decodeURIComponent(url.password),
        image: "external",
        stop: async () => undefined,
      };
    }
    const prefix = dockerPrefix();
    if (prefix === null) {
      return null;
    }
    const [command, ...front] = prefix;
    const run = (args: readonly string[], timeout = 120_000) => spawnSync(command as string, [...front, ...args], { encoding: "utf8", timeout });
    const name = `${HARNESS_NAME}-test-minio-${process.pid}`;
    const remove = (): void => {
      run(["rm", "-f", name], 60_000);
    };
    process.once("exit", remove);
    const forced = process.env["S3_TEST_IMAGE"];
    const recipes = forced === undefined || forced === "" ? RECIPES : RECIPES.filter((recipe) => recipe.image.startsWith(forced));
    try {
      for (const recipe of recipes) {
        const port = await freePort();
        const began = Date.now();
        const env = recipe.env.flatMap((entry) => ["-e", entry]);
        const result = run(["run", "-d", "--name", name, ...env, "-p", `127.0.0.1:${port}:${recipe.port}`, recipe.image, ...recipe.command]);
        if (result.status !== 0) {
          remove();
          continue;
        }
        if (recipe.after !== undefined && run(["exec", name, ...recipe.after]).status !== 0) {
          remove();
          continue;
        }
        const endpoint = `http://127.0.0.1:${port}`;
        await healthy(`${endpoint}${recipe.health}`);
        console.warn(`S3 test server ${recipe.image} ready in ${((Date.now() - began) / 1000).toFixed(1)}s (container ${name})`);
        return { endpoint, bucket: BUCKET, accessKeyId: ACCESS, secretAccessKey: SECRET, image: recipe.image, stop: async () => remove() };
      }
      return null;
    } catch (error) {
      remove();
      throw error;
    }
  })();
  return started;
}

/** Only disposable MinIO: never change versioning on a person's external bucket.
 * The owning server fixture removes the whole task container, including versions. */
export async function versionedMinioBucket(server: MinioServer): Promise<string | null> {
  if (!server.image.startsWith("minio/")) return null;
  const bucket = `files-versioned-${randomUUID()}`;
  const requests = new S3Requests({ ...server, bucket, region: "us-east-1" });
  const created = await requests.request("PUT", null);
  await created.body?.cancel();
  if (!created.ok) throw s3Failure(created);
  const enabled = await requests.request("PUT", null, {
    query: { versioning: "" }, headers: { "content-type": "application/xml" },
    body: '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>',
  });
  await enabled.body?.cancel();
  if (!enabled.ok) throw s3Failure(enabled);
  return bucket;
}
