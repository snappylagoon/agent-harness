import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_URL, type IStorage, MULTI_PROCESS, databaseOf, openStorage } from "@agent-harness/storage/Storage";
import type { IEventLog } from "@agent-harness/storage/EventLog";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";

const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
const DATABASE = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL);

/** Whether the tests run on a server storage (PostgreSQL), where there is no file for a second process to share. */
export const ON_SERVER = DATABASE === "postgres";

let counter = 0;

export type TestStore = {
  readonly storage: IStorage;
  readonly url: string;
  readonly schema: string | undefined;
  /** Another connection to the same store (another process, as far as the database can tell). */
  another(): Promise<IStorage>;
  close(): Promise<void>;
};

/** A fresh store with its tables: one temporary file, or a schema of its own on a server. */
export async function openTestStore(): Promise<TestStore> {
  counter += 1;
  const schema = ON_SERVER ? `t_${process.pid}_${Date.now().toString(36)}_${counter}` : undefined;
  const dir = ON_SERVER ? null : mkdtempSync(join(tmpdir(), "bus-"));
  const url = ON_SERVER ? STORAGE_URL : `${DATABASE === "sqlite" ? "sqlite" : "libsql"}:${join(dir ?? "", "bus.db").replaceAll("\\", "/")}`;
  const open = async (): Promise<IStorage> => await openStorage(url, { ...MULTI_PROCESS, poolSize: 2, ...(schema === undefined ? {} : { schema }) });
  const opened: IStorage[] = [];
  const storage = await open();
  opened.push(storage);
  await storage.createSchema();
  return {
    storage,
    url,
    schema,
    async another() {
      const next = await open();
      opened.push(next);
      return next;
    },
    async close() {
      for (const one of opened) {
        await one.close().catch(() => undefined);
      }
      if (dir !== null) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // a file still held on Windows: the temporary folder is left
        }
      }
    },
  };
}

/** Runs `body` on the event log of a storage's unit and commits, so the read does not keep a transaction open. */
export async function inLog<T>(storage: IStorage, body: (log: IEventLog) => Promise<T>): Promise<T> {
  const uow = (await storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
  try {
    return await body(uow.eventLog);
  } finally {
    await uow.commit();
  }
}

/** Polls `check` until it holds, or fails after `ms`. */
export async function until(check: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error("STALE: condition not reached");
    }
    await Bun.sleep(20);
  }
}
