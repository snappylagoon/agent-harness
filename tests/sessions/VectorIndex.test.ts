import { describe, expect, test } from "bun:test";

import { fresh } from "../db/support";
import { ask, vectorIndexRules, world } from "./VectorIndexContract";

// The rules of `IVectorIndex` (the default brute-force one): the database decides the candidates, the index only ranks them.
vectorIndexRules("brute force", async () => fresh().uow);

describe("the brute-force index's scan bound", () => {
  test("the newest are ranked, and the cut is reported", async () => {
    const uow = await world(async () => fresh().uow);
    const cut = await uow.vectorIndex.nearest(ask({}, { scanLimit: 1 }));
    expect(cut).toMatchObject({ truncated: true, scanned: 1 });
    expect(cut.hits.map((hit) => hit.ownerId)).toEqual(["bob"]);
    expect((await uow.vectorIndex.nearest(ask({}, { scanLimit: 2 }))).truncated).toBe(false);
  });
});
