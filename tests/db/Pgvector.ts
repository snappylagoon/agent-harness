import { spawnSync } from "node:child_process";
import { createServer } from "node:net";

import { SQL } from "bun";

import { openStorage } from "@agent-harness/storage/Storage";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import type { IClock } from "@agent-harness/core/Clock";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

/**
 * A PostgreSQL with the pgvector extension for the pgvector index tests: the `pgvector/pgvector` image, run through Docker (`docker`,
 * or `wsl docker` on a Windows machine whose Docker lives in WSL). `PGVECTOR_URL` (`postgres://user:pw@host:port/postgres`) names a
 * server that is already running (nothing is started or stopped). With neither, `pgvectorServer()` is null and the tests skip.
 * The container is named `<project name>-test-pgvector-<pid>` and is removed by `stop()` and when the process exits; no other
 * container is ever touched.
 */
export type PgvectorServer = { readonly admin: string; readonly stop: () => Promise<void> };

const PASSWORD = "pgvector-test-pw";

function docker(args: readonly string[]): { readonly ok: boolean; readonly out: string } {
  for (const prefix of [["docker"], ["wsl", "docker"]] as const) {
    const [command, ...front] = prefix;
    const run = spawnSync(command as string, [...front, ...args], { encoding: "utf8", timeout: 120_000 });
    if (run.status === 0) {
      return { ok: true, out: run.stdout.trim() };
    }
  }
  return { ok: false, out: "" };
}

/** Which way reaches Docker, or null. */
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

async function accepting(url: string): Promise<void> {
  const until = Date.now() + 60_000;
  for (;;) {
    const client = new SQL(url);
    try {
      await client`select 1`;
      return;
    } catch (error) {
      if (Date.now() > until) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      await client.close().catch(() => undefined);
    }
  }
}

let started: Promise<PgvectorServer | null> | null = null;

export function pgvectorServer(): Promise<PgvectorServer | null> {
  started ??= (async () => {
    const given = process.env["PGVECTOR_URL"];
    if (given !== undefined && given !== "") {
      return { admin: given, stop: async () => undefined };
    }
    const prefix = dockerPrefix();
    if (prefix === null) {
      return null;
    }
    const name = `${HARNESS_NAME}-test-pgvector-${process.pid}`;
    const remove = (): void => {
      const [command, ...front] = prefix;
      spawnSync(command as string, [...front, "rm", "-f", name], { encoding: "utf8", timeout: 60_000 });
    };
    process.once("exit", remove);
    try {
      const port = await freePort();
      const run = docker(["run", "-d", "--name", name, "-e", `POSTGRES_PASSWORD=${PASSWORD}`, "-p", `127.0.0.1:${port}:5432`, "pgvector/pgvector:pg17"]);
      if (!run.ok) {
        remove();
        return null;
      }
      const admin = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`;
      await accepting(admin);
      return { admin, stop: async () => remove() };
    } catch (error) {
      remove();
      throw error;
    }
  })();
  return started;
}

let databases = 0;

/** A unit of work on a new database of the server, with the tables made and the pgvector index installed. */
export async function pgvectorUnit(server: PgvectorServer, clock: IClock, dimensions: readonly number[] = []): Promise<ISessionUnitOfWork> {
  const name = `vi_${process.pid}_${Date.now().toString(36)}_${(databases += 1)}`;
  const admin = new SQL(server.admin);
  try {
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.close();
  }
  const storage = await openStorage(server.admin.replace(/\/[^/]*$/, `/${name}`), { clock, poolSize: 2, vectorIndex: "pgvector", pgvectorDimensions: dimensions });
  await storage.createSchema();
  return await storage.unitOfWork();
}
