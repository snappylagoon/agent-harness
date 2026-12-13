import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SQL } from "bun";
import EmbeddedPostgres from "storage-mikro-postgres/Embedded";

/**
 * A PostgreSQL to run the storage scenarios against. Every backend has a file `tests/bdd/storage/<name>.ts` exporting
 * `provision()`: a fresh, empty store reachable by URL, and how to stop it (storage/sqlite.ts).
 *
 * The server, in the order tried:
 *
 *  1. `STORAGE_PG_URL` (`postgres://user:pw@host:port/postgres`): a server that is already running (a local PostgreSQL, a
 *     `docker run postgres:16`); the account must be allowed to `CREATE DATABASE`. Nothing is started or stopped.
 *  2. the `embedded-postgres` package: a real PostgreSQL binary (a devDependency, nothing installed globally), started once
 *     per test process on a free port in a temporary data directory, and stopped by `shutdown()` (the BDD test file calls it
 *     after all scenarios; the package also stops it when the process exits).
 *
 * Each `provision()` makes a database of its own on that server, dropped by the `stop` it returns, so scenarios share nothing.
 */
export type Provisioned = { readonly url: string; readonly stop?: () => Promise<void> };

type Server = {
  /** Connection URL of the maintenance database, with the account. */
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

/**
 * `start()` returns when the process is up, which on a loaded machine can be before the server accepts connections ("Failed to
 * connect"): ask until it answers, for a bounded time, and then fail with what it said.
 */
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
      // a byte-order collation, as SQLite's, so ordering by an id or a name means the same here; no fsync: a test database
      initdbFlags: ["--locale=C", "--encoding=UTF8"],
      postgresFlags: ["-c", "fsync=off", "-c", "max_connections=600", "-c", "deadlock_timeout=200ms", "-c", "log_lock_waits=off", ...(process.env["STORAGE_PG_LOG"] === "1" ? ["-c", "log_statement=ddl"] : [])],
      // STORAGE_PG_LOG=1 shows the server log (a deadlock names the statements that met)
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

/**
 * The server, started once. A start that fails is forgotten, so the next scenario starts it afresh instead of every postgres
 * scenario after it inheriting the failure: `bun test` kills the child processes of a scenario that times out, and that includes
 * an `initdb` that the warm-up started and that a loaded machine had not finished (SIGTERM, then every postgres scenario failed).
 */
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

/** A fresh, empty database on the server: its URL, and how to drop it. */
export async function provision(): Promise<Provisioned> {
  // one retry: the server that failed to start (see `server`) is started again, and a second failure is reported as it is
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

/** How many databases `provision` made (a test that asserts it ran against the server). */
export function provisionedCount(): number {
  return provisioned;
}

/** The server's version line, for a report. */
export async function serverVersion(): Promise<string> {
  const where = await server();
  const rows = (await where.client.unsafe("select version() as version")) as { version: string }[];
  return rows[0]?.version ?? "unknown";
}

/** Stop the server this process started (an external `STORAGE_PG_URL` server is left alone). Safe to call twice. */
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

// The server outlives the scenarios that use it, and goes when the process does. `embedded-postgres` hooks the exit as well;
// this one is synchronous and so also covers a process that is killed part-way, by pid from the data directory.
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
    // already stopped
  }
});

/** Start the server now, so the first scenario does not pay for `initdb` against its timeout. Errors surface at `provision`. */
export function warmUp(): void {
  void server().catch(() => {});
}
