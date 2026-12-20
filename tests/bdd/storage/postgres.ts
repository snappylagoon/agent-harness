import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SQL } from "bun";
import EmbeddedPostgres from "storage-mikro-postgres/Embedded";

export type Provisioned = { readonly url: string; readonly stop?: () => Promise<void> };

type Server = {
  readonly admin: string;
  readonly host: string;
  readonly credentials: string;
  readonly client: SQL;
};

type Embedded = { readonly pg: EmbeddedPostgres; readonly dir: string; readonly port: number; initialised: boolean };

const PASSWORD = "storage-test-pw";

let embedded: Embedded | null = null;
let running: Promise<Server> | null = null;
let databases = 0;
let provisioned = 0;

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

async function untilAccepting(client: SQL, timeoutMs = 60_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      await client.unsafe("select 1");
      return;
    } catch (error) {
      if (Date.now() > until) {
        throw new Error(`the embedded PostgreSQL did not accept connections within ${timeoutMs} ms: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

async function startEmbedded(): Promise<Server> {
  if (embedded === null) {
    const dir = mkdtempSync(join(tmpdir(), "storage-postgres-"));
    const port = await freePort();
    const pg = new EmbeddedPostgres({
      databaseDir: dir,
      user: "postgres",
      password: PASSWORD,
      port,
      persistent: true,
      initdbFlags: ["--locale=C", "--encoding=UTF8"],
      postgresFlags: ["-c", "fsync=off", "-c", "max_connections=600", "-c", "deadlock_timeout=200ms", "-c", "log_lock_waits=off", ...(process.env["STORAGE_PG_LOG"] === "1" ? ["-c", "log_statement=ddl"] : [])],
      onLog: process.env["STORAGE_PG_LOG"] === "1" ? (message) => console.error("PGLOG", message) : () => {},
      onError: process.env["STORAGE_PG_LOG"] === "1" ? (message) => console.error("PGLOG", String(message)) : () => {},
    });
    embedded = { pg, dir, port, initialised: false };
  }
  if (!embedded.initialised) {
    await embedded.pg.initialise();
    embedded.initialised = true;
  }
  await embedded.pg.start();
  const host = `127.0.0.1:${embedded.port}`;
  const credentials = `postgres:${PASSWORD}`;
  const client = new SQL(`postgres://${credentials}@${host}/postgres`, { max: 2 });
  await untilAccepting(client);
  return { admin: `postgres://${credentials}@${host}/postgres`, host, credentials, client };
}

async function server(): Promise<Server> {
  const attempt = (running ??= (async (): Promise<Server> => {
    const given = process.env["STORAGE_PG_URL"];
    if (given === undefined || given === "") {
      return await startEmbedded();
    }
    const url = new URL(given);
    return {
      admin: given,
      host: url.host,
      credentials: `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
      client: new SQL(given, { max: 2 }),
    };
  })());
  try {
    return await attempt;
  } catch (error) {
    if (running === attempt) {
      running = null;
      if (embedded !== null) {
        const dead = embedded;
        embedded = null;
        await dead.pg.stop().catch(() => {});
        rmSync(dead.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
    throw error;
  }
}

export async function provision(): Promise<Provisioned> {
  const where = await server().catch(async () => await server());
  databases += 1;
  provisioned += 1;
  const name = `scenario_${process.pid}_${Date.now().toString(36)}_${databases}`;
  await where.client.unsafe(`CREATE DATABASE "${name}"`);
  return {
    url: `postgres://${where.credentials}@${where.host}/${name}`,
    stop: async () => {
      await where.client.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}

export function provisionedCount(): number {
  return provisioned;
}

export async function serverVersion(): Promise<string> {
  const where = await server();
  const rows = (await where.client.unsafe("select version() as version")) as { version: string }[];
  return rows[0]?.version ?? "unknown";
}

export async function shutdown(): Promise<void> {
  const current = running;
  running = null;
  if (current === null) {
    return;
  }
  const where = await current.catch(() => null);
  await where?.client.close().catch(() => {});
  if (embedded !== null) {
    await embedded.pg.stop().catch(() => {});
    rmSync(embedded.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    embedded = null;
  }
}

process.on("exit", () => {
  if (embedded === null) {
    return;
  }
  try {
    const pid = Number((readFileSync(join(embedded.dir, "postmaster.pid"), "utf8").split("\n")[0] ?? "").trim());
    if (Number.isInteger(pid) && pid > 0) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
      } else {
        process.kill(pid, "SIGINT");
      }
    }
  } catch {
  }
});

export function warmUp(): void {
  void server().catch(() => {});
}
