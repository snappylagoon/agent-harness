import { join } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";
import { LAUNCH_CALLER_ID } from "@agent-harness/plugin-auth";

import { seedLongSession } from "../../tests/support/LongSession";
import { seedSession } from "../../tests/db/support";

export const HOST_DB_FILE = "agent.db";
export const SEED_MESSAGES_PER_TURN = 4;
/** The tenant of a stress host: the host default. */
export const SEED_TENANT = "default";
const SEED_OUTPUT_BYTES = 200;

export type SeedOptions = {
  readonly dataDir: string;
  readonly sessions: number;
  /** About this many messages per session; the real count is a multiple of 4 (user, assistant, tool, assistant). */
  readonly messages: number;
  /** The session owner; default the caller of the launch token the stress host uses. */
  readonly ownerId?: string;
  readonly tenant?: string;
};

export type SeedResult = { readonly sessionIds: string[]; readonly turnIds: string[]; readonly messages: number };

/** The libsql url of the host database in a data folder. */
export function hostDbUrl(dataDir: string): string {
  return `libsql:${join(dataDir, HOST_DB_FILE).replaceAll("\\", "/")}`;
}

/** Seeds long sessions into the host DB file before the host starts. Commits and closes the storage. */
export async function seedTranscriptSessions(options: SeedOptions): Promise<SeedResult> {
  const turns = Math.max(1, Math.ceil(options.messages / SEED_MESSAGES_PER_TURN));
  const storage = await openStorage(hostDbUrl(options.dataDir), { poolSize: 2 });
  const sessionIds: string[] = [];
  const turnIds: string[] = [];
  try {
    await storage.createSchema();
    for (let index = 0; index < options.sessions; index += 1) {
      const uow = await storage.unitOfWork("stress-seed");
      const { session, timeline } = await seedSession(uow, { ownerId: options.ownerId ?? LAUNCH_CALLER_ID, tenant: options.tenant ?? SEED_TENANT, title: `Stress seed ${index + 1}` });
      turnIds.push(...(await seedLongSession(uow, session, timeline, { turns, calls: 1, outputBytes: SEED_OUTPUT_BYTES })));
      await uow.commit();
      sessionIds.push(session.id);
    }
  } finally {
    await storage.close();
    Bun.gc(true);
  }
  return { sessionIds, turnIds, messages: turns * SEED_MESSAGES_PER_TURN };
}
