import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { DEFAULT_URL, type IStorage, databaseOf, openStorage } from "@agent-harness/storage/Storage";
import {
  type Session,
  type SessionTimeline,
  type SessionTurn,
  newSession,
  newSessionTimeline,
  newSessionTurn,
  newSessionType,
} from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { AiToolCallSchema } from "@agent-harness/agent/tools/Call";
import { lazyUnit } from "@agent-harness/storage/LazyUnit";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { createVisibility, OwnerOnly } from "@agent-harness/sessions/Access";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

export const START = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));

/** An embedder's claim, live from `at` for an hour: what a test passes to a claim. */
export const leaseOf = (by = "test", at: Date = START): { by: string; at: Date; until: Date } => ({ by, at, until: new Date(at.getTime() + 3_600_000) });

/**
 * Where the kept tests run: on the default storage, MikroORM over libSQL, one temporary file per `fresh()`. With `STORAGE_URL`
 * set the same tests run on another database instead, the assertions untouched:
 *
 *     STORAGE_URL=libsql: bun test tests/sessions                            MikroORM over libSQL (the default: temporary files)
 *     STORAGE_URL=sqlite: bun test tests/sessions                            MikroORM over SQLite (temporary files)
 *     bun examples/WithPostgres.ts bun test tests/sessions                    MikroORM over PostgreSQL (the script starts a server, sets STORAGE_URL)
 *     STORAGE_URL=postgres://user:pw@host/db bun test tests/sessions         a server you run (use a throwaway database)
 *
 * A file storage (a SQLite or libSQL URL with a path, or none) is one temporary file per `fresh()`. A server storage (PostgreSQL)
 * is a schema of its own per `fresh()`. `fileUnit(path)` is a unit on its own connection to the store that
 * `path` names (another process, as far as the database can tell). Every unit is handed out before its storage is open
 * (`lazyUnit`), so `fresh()` stays synchronous for any ORM.
 */
const STORAGE_URL = process.env["STORAGE_URL"] ?? "";

/** The database the kept tests run on: the URL's, else the default store's (libSQL). */
const DATABASE = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL);

/** Whether the tests run on a server storage (PostgreSQL) rather than a SQLite-family file. */
export const ON_SERVER = DATABASE === "postgres";

let schemas = 0;
const byPath = new Map<string, string>();

const newSchema = (): string => `t_${process.pid}_${Date.now().toString(36)}_${(schemas += 1)}`;

/** The URL of a file store at `path`, in the scheme of the database the tests run on. */
function fileUrl(path: string): string {
  return `${DATABASE === "sqlite" ? "sqlite" : "libsql"}:${path.replaceAll("\\", "/")}`;
}

/** A storage, with its tables made. `schema` is the namespace on a server. */
async function openStore(url: string, clock: ManualClock, schema?: string): Promise<IStorage> {
  const storage = await openStorage(url, { clock, poolSize: 2, ...(schema === undefined ? {} : { schema }) });
  // safe to repeat and to run at once: every unit that opens a store makes sure its tables are there
  await storage.createSchema();
  return storage;
}

const unitOf = (storage: Promise<IStorage>): ISessionUnitOfWork => lazyUnit(storage.then(async (opened) => await opened.unitOfWork()));

/** A fresh store with the session tables, a manual clock, and a unit of work on them. */
export function fresh(): { readonly clock: ManualClock; readonly uow: ISessionUnitOfWork } {
  const clock = new ManualClock(START);
  if (ON_SERVER) {
    return { clock, uow: unitOf(openStore(STORAGE_URL, clock, newSchema())) };
  }
  const base = STORAGE_URL.replace(/^[a-z]+:/i, "");
  const dir = mkdtempSync(join(base === "" || base === ":memory:" ? tmpdir() : base, "fresh-"));
  return { clock, uow: unitOf(openStore(fileUrl(join(dir, "fresh.db")), clock)) };
}

/** A unit of work on its own connection to a store: another process or request, as far as the database can tell. */
export function fileUnit(path: string, create: boolean): ISessionUnitOfWork {
  const clock = new ManualClock(START);
  if (ON_SERVER) {
    let schema = byPath.get(path);
    if (schema === undefined) {
      schema = newSchema();
      byPath.set(path, schema);
    }
    return unitOf(openStore(STORAGE_URL, clock, schema));
  }
  // an existing file already has its tables: `create` only says that the caller expects to make them
  void create;
  return unitOf(openStore(fileUrl(path), clock));
}

/** A session type, a session, its root timeline (made the active one) and nothing else, committed. */
export async function seedSession(
  uow: ISessionUnitOfWork,
  init: Partial<Session> = {},
): Promise<{ readonly session: Session; readonly timeline: SessionTimeline }> {
  if ((await uow.sessionTypes.get("chat")) === null) {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  }
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", ...init });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  return { session, timeline };
}

/** A turn on the timeline at `depth`, appended to it. */
export async function seedTurn(
  uow: ISessionUnitOfWork,
  session: Session,
  timeline: SessionTimeline,
  depth: number,
  init: Partial<SessionTurn> = {},
): Promise<SessionTurn> {
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth, ...init });
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth });
  return turn;
}

export const userMessage = (id: string, text: string) => aiMessageFromText(AiRole.USER, text, { id });

/** A pending tool call, as the loop would hold it. */
export function toolCall(callId: string, init: Record<string, unknown> = {}) {
  return AiToolCallSchema.parse({
    callId,
    toolUseId: `use-${callId}`,
    step: 1,
    name: "search",
    sourceMessageId: "m1",
    sourceContentIndex: 0,
    ...init,
  });
}

/** An environment whose access policy makes every caller a tenant administrator, and such a caller: for steps that read the tenant's memory as a whole. */
export function asTenantAdmin(env: SessionEnv): { readonly env: SessionEnv; readonly caller: AiCaller } {
  const policy = new (class extends OwnerOnly {
    override visibility() {
      return createVisibility({ everything: true });
    }
  })();
  return { env: { ...env, access: policy }, caller: AiCallerSchema.parse({ id: "tenant-admin" }) };
}
