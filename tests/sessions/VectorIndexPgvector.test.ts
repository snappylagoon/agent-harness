import { afterAll, describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { newSessionVector } from "@agent-harness/sessions/records/index";
import { pgvectorServer, pgvectorUnit } from "../db/Pgvector";
import { seedSession } from "../db/support";
import { boundaryOf, embedded, factWorld } from "./MemorySupport";
import { ask, vectorIndexRules, world } from "./VectorIndexContract";

// The opt-in pgvector index (`openStorage(url, { vectorIndex: "pgvector" })`) keeps the same rules as brute force. It needs the
// `pgvector/pgvector` image through Docker (or PGVECTOR_URL): without either the tests are skipped, so a machine with no Docker stays green.

const server = await pgvectorServer();
afterAll(async () => await server?.stop());
if (server === null) {
  console.warn("VectorIndexPgvector: skipped, Docker is not reachable (set PGVECTOR_URL to a pgvector server to run it)");
}

// A fresh database per test on a Docker server: seconds on a free machine, much more under load.
const PGVECTOR_TEST_MS = 120_000;

const clock = (): ManualClock => new ManualClock(new Date(Date.UTC(2026, 0, 1)));

describe.skipIf(server === null)("the pgvector index", () => {
  const open = async () => await pgvectorUnit(server!, clock());
  vectorIndexRules("pgvector", open, PGVECTOR_TEST_MS);

  test("it ranks the whole candidate set: scanLimit is the most vectors ranked, nothing is reported cut", async () => {
    const found = await (await world(open)).vectorIndex.nearest(ask({}, { scanLimit: 1 }));
    expect(found).toMatchObject({ truncated: false });
    expect(found.hits.map((hit) => hit.ownerId)).toEqual(["ann"]);
  }, PGVECTOR_TEST_MS);

  test("vectors of another size are not candidates, and do not break the ranking", async () => {
    const uow = await world(open);
    const { session } = await seedSession(uow, { ownerId: "ann", tenant: "acme" });
    await uow.vectorIndex.put(newSessionVector({ ownerKind: "turn_summary", ownerId: "wide", tenant: "acme", sessionId: session.id, model: "m", vector: [1, 0, 0] }));
    await uow.commit();
    expect((await uow.vectorIndex.nearest(ask())).hits.map((hit) => hit.ownerId)).toEqual(["ann", "bob"]);
  }, PGVECTOR_TEST_MS);

  test("a fact's neighbours go through it, bounded to the boundary and never the fact itself", async () => {
    const made = { clock: clock(), uow: await open() };
    const facts = await factWorld(made);
    const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute));
    await embedded(facts, "tea", [1, 0], at(1));
    await embedded(facts, "coffee", [0.6, 0.8], at(2));
    const near = await facts.uow.memories.neighbours(boundaryOf(facts.session), [1, 0], "m", 5, "none", 10);
    expect(near.near.map(([fact]) => fact.statement)).toEqual(["tea", "coffee"]);
    expect(near.truncated).toBe(false);
  }, PGVECTOR_TEST_MS);

  test("an HNSW index (approximate) answers the same on a small set", async () => {
    const uow = await world(async () => await pgvectorUnit(server!, clock(), [2]));
    expect((await uow.vectorIndex.nearest(ask())).hits.map((hit) => hit.ownerId)).toEqual(["ann", "bob"]);
  }, PGVECTOR_TEST_MS);
});
