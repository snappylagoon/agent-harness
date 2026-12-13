import { spawnSync } from "node:child_process";
import { createServer } from "node:net";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

/**
 * An S3 compatible server for the S3 file store tests, run through Docker (`docker`, or `wsl docker` on a Windows machine whose
 * Docker lives in WSL). `S3_TEST_URL` (`http://access:secret@host:port/bucket`) names a server that is already running (nothing is
 * started or stopped). With neither, `minioServer()` is null and the tests skip.
 *
 * The server is MinIO (`minio/minio`, a sub-folder of its data directory is a bucket, made with `docker exec`). Where that image
 * cannot be pulled (a registry that blocks it), `adobe/s3mock` is the fallback, with the bucket made through its environment;
 * `S3_TEST_IMAGE` forces one image. The container is named `<project name>-test-minio-<pid>`, is removed by `stop()` and when the
 * process exits (even after a failure), and no other container is ever touched. Every wait is bounded and prints `STALE: <step>`.
 */
export type MinioServer = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Which server answered: the image name, or `external`. */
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
  /** Run in the container once it is up (making the bucket). */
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

/** Wait until the server answers its health URL, within `READY_MS`; print `STALE` and fail when it does not. */
async function healthy(url: string): Promise<void> {
  const until = Date.now() + READY_MS;
  for (;;) {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (answer.status < 500) {
        return;
      }
    } catch {
      // not up yet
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

/**
 * The one server of this process, shared by every test file that asks: each caller's `stop()` counts, and the container is removed when
 * the last holder has stopped, and the next caller then starts a new one (a file that stopped it first would otherwise take it from a file still running).
 */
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
