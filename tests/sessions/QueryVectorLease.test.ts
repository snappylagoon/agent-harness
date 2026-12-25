import { expect, test } from "bun:test";
import { queryVector } from "@agent-harness/sessions/services/SessionMemorySearch";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

test("the query embedding runs outside the unit, so the lease is free during the network call", async () => {
  const log: string[] = [];
  const uow = {
    async outside<T>(fn: () => Promise<T>): Promise<T> {
      log.push("outside:begin");
      try {
        return await fn();
      } finally {
        log.push("outside:end");
      }
    },
  };
  const client = {
    async capabilities() {
      return { input: { purposes: false }, output: { dimensions: new Set<number>() } };
    },
    async embed() {
      log.push("embed");
      return { message: { content: [{ kind: "embedding", vector: [1, 2] }] } };
    },
  };
  const vector = await queryVector({ uow, client } as unknown as SessionEnv, { model: "m" } as never, "hello");
  expect(vector).toEqual([1, 2]);
  expect(log).toEqual(["outside:begin", "outside:end", "outside:begin", "embed", "outside:end"]);
});
