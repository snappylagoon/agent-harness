import { describe, expect, test } from "bun:test";

import * as Adapter from "@agent-harness/storage/Adapter";
import { openStorage } from "@agent-harness/storage/Storage";

describe("storage adapter contract", () => {
  test("exposes only the narrow adapter surface drivers build on", () => {
    expect(Object.keys(Adapter).sort()).toEqual([
      "ENTITY_SCHEMAS",
      "MikroStorage",
      "SQLITE_READ_PRAGMAS",
      "WAL_PRAGMAS",
      "beginPolicy",
      "busy",
      "installPgvector",
      "installPluginVectorsPgvector",
      "missingHotIndexes",
      "wrapBegin",
      "wrapWriteCount",
    ]);
  });

  test.each(["sqlite", "libsql"])("%s drivers open, create schema and close an in-memory store", async (scheme) => {
    const store = await openStorage(`${scheme}::memory:`, {});
    try {
      await store.createSchema();
      expect(store.orm).toBe("mikro");
      const unit = await store.unitOfWork();
      await unit.rollback();
    } finally {
      await store.close();
    }
  });
});
