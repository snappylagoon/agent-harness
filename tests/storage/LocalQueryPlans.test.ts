import { expect, test } from "bun:test";

import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import { createVisibility } from "@agent-harness/sessions/Access";
import { openStorage } from "@agent-harness/storage/Storage";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { withLocalFile } from "../db/LocalFile";

type Query = { readonly sql: string; readonly params: readonly unknown[] };
type HotQuery = {
  readonly index: string;
  readonly run?: (unit: ISessionUnitOfWork) => Promise<unknown>;
  readonly sql?: string;
  readonly params?: readonly unknown[];
  readonly sortsJoin?: boolean;
};

const visible = createVisibility({ everything: true, tenant: "default" });
const queries: readonly HotQuery[] = [
  { index: "ix_sessions_tenant_owner_updated", run: unit => unit.sessions.list({ visible, ownerId: "owner", limit: 50 }) },
  { index: "ix_sessions_tenant_updated", run: unit => unit.sessions.list({ visible, limit: 50 }) },
  { index: "ix_session_messages_id", run: unit => unit.messages.turnsOf(["first", "last"]) },
  { index: "ix_events_time", run: unit => (unit as MikroSessionUnitOfWork).eventLog.trimByAge(new Date("2026-01-01"), 500) },
  {
    index: "ix_session_turn_edges_tenant",
    run: unit => unit.search.edges("default", { visible, sessionTypes: null, labels: null, since: null, until: null, timeline: "all", edge: null, limit: 50 }),
    // Edge recency comes from the joined turn.
    sortsJoin: true,
  },
  { index: "ix_session_turns_session_state", run: unit => unit.turns.inFlight("session") },
  { index: "ix_sessions_forked_from", sql: "update sessions set forked_from_session_id = null where forked_from_session_id = ?", params: ["session"] },
  { index: "ix_session_turns_origin", sql: "update session_turns set origin_turn_id = null where origin_turn_id in (?, ?)", params: ["first", "last"] },
];

test.each(["libsql", "sqlite"])("%s restores hot indexes on an existing store and uses them", async (scheme) => withLocalFile("agh-indexes-", async (file) => {
  await using storage = await openStorage(scheme + ":" + file) as MikroStorage;
  await storage.createSchema();
  const connection = storage.mikro.em.getConnection();
  for (const { index } of queries) await connection.execute("drop index " + index);
  await storage.createSchema();

  const captured: Query[] = [];
  storage.mikro.config.set("onQuery", (sql, params) => {
    captured.push({ sql, params });
    return sql;
  });
  for (const { index, sql, params, sortsJoin, run } of queries) {
    let query: Query;
    if (run !== undefined) {
      await using unit = await storage.unitOfWork();
      captured.length = 0;
      await run(unit);
      expect(captured).toHaveLength(1);
      query = captured[0]!;
    } else {
      query = { sql: sql!, params: params ?? [] };
    }
    const plan = await connection.execute<{ detail: string }[]>("explain query plan " + query.sql, [...query.params]);
    const details = plan.map(({ detail }) => detail).join("\n");
    expect(details).toContain(index);
    expect(details).not.toMatch(/\bSCAN\b/i);
    if (!sortsJoin) expect(details).not.toMatch(/TEMP B-TREE/i);
  }
}), 5_000);
