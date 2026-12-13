import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { createVisibility } from "@agent-harness/sessions/Access";
import { SessionTurnState, edgeOwnerId, newSessionTurnEdge, newSessionVector } from "@agent-harness/sessions/records/index";
import type { HistoryScan } from "@agent-harness/sessions/repositories/Search";
import { fresh, seedSession, seedTurn } from "../db/support";

// A scan's filters are in its SQL, so none of them lets a hit fall outside the bound: what is excluded or filtered out is never read.

const TENANT = "acme";
const day = (n: number): Date => new Date(Date.UTC(2026, 0, n, 12));

/** Two sessions: the caller's own with the three newest turns, and another's with two older ones; each turn has its first edge and a vector. */
async function twoSessions() {
  const { uow } = fresh();
  const own = await seedSession(uow, { ownerId: "ann", tenant: TENANT });
  const other = await seedSession(uow, { ownerId: "ann", tenant: TENANT });
  const turns: { readonly session: string; readonly id: string; readonly at: number }[] = [];
  const turn = async (made: typeof own, depth: number, at: number): Promise<void> => {
    const one = await seedTurn(uow, made.session, made.timeline, depth, { startedAt: day(at), state: SessionTurnState.FinalAnswer });
    await uow.messages.append({ turnId: one.id, id: `m${at}`, sequence: 0, message: aiMessageFromText(AiRole.USER, `said on day ${at}`, { id: `m${at}` }), createdAt: day(at) });
    await uow.edges.add(newSessionTurnEdge({ turnId: one.id, edge: "first", sessionId: made.session.id, tenant: TENANT, role: "user", messageId: `m${at}` }));
    await uow.vectors.write(
      newSessionVector({ ownerKind: "edge", ownerId: edgeOwnerId(one.id, "first"), tenant: TENANT, sessionId: made.session.id, model: "m", vector: [1, 0], embeddedAt: day(at) }),
    );
    turns.push({ session: made.session.id, id: one.id, at });
  };
  await turn(other, 1, 1);
  await turn(other, 2, 2);
  for (const at of [3, 4, 5]) {
    await turn(own, at - 2, at);
  }
  await uow.commit();
  return { uow, own: own.session, other: other.session };
}

const scan = (extra: Partial<HistoryScan> = {}): HistoryScan => ({
  visible: createVisibility({ everything: true, tenant: TENANT }),
  sessionTypes: null,
  labels: null,
  since: null,
  until: null,
  timeline: "all",
  edge: null,
  limit: 5,
  ...extra,
});

describe("the filters of a search scan are in its SQL", () => {
  test("an excluded session never uses up the bound", async () => {
    const world = await twoSessions();
    const rows = await world.uow.search.edges(TENANT, scan({ limit: 2, excludeSessionIds: [world.own.id] }));
    expect(rows.map((row) => row.sessionId)).toEqual([world.other.id, world.other.id]);
  });

  test.each([
    ["since", { since: day(3) }, 3],
    ["until", { until: day(3) }, 2],
    ["exclusion", { excludeSessionIds: ["nobody"] }, 5],
  ] as const)("the vector scan follows the candidates' %s", async (_name, filter, expected) => {
    const world = await twoSessions();
    const query = { tenant: TENANT, ownerKind: "edge", model: "m", dimensions: 2, limit: 10, candidates: scan(filter) } as const;
    expect((await world.uow.vectors.scan(query)).length).toBe(expected);
    expect((await world.uow.vectors.scan({ ...query, candidates: null })).length).toBe(5);
  });
});
