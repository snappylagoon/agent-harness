import { expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ASPECT_IDS, OPERATIONS } from "../../packages/core/src/operations/Names";


const TITLE = OPERATIONS["title.generate"].id;
const SUMMARY = OPERATIONS["compaction.context"].id;

const setup = async () => {
  const { client } = createDemoBackend({ validate: true });
  const sessionId = (await client.sessions.create({ title: "t" })).session.id;
  const end = async (message: string) => {
    const started = await client.turns.start({ sessionId, message });
    for await (const event of client.turns.follow({ sessionId, turnId: started.turn!.id })) {
      void event;
    }
  };
  return { client, sessionId, end };
};

test("the catalogue has every operation of the core's table", async () => {
  const { client } = await setup();
  const catalogue = await client.operations.catalogue({});
  expect(catalogue.aspects.flatMap((aspect) => aspect.operations.map((one) => one.id))).toEqual(Object.keys(OPERATIONS).sort((a, b) => ASPECT_IDS.indexOf(OPERATIONS[a as keyof typeof OPERATIONS].aspect) - ASPECT_IDS.indexOf(OPERATIONS[b as keyof typeof OPERATIONS].aspect)));
});

test("a session lists seeded runs, filtered and paged, and one run with its attempts", async () => {
  const { client, sessionId } = await setup();
  const all = await client.sessions.operations.list({ sessionId });
  expect(all.items.length).toBeGreaterThan(2);
  const escalated = await client.sessions.operations.list({ sessionId, status: "escalated" });
  expect(escalated.items.map((run) => run.aspect)).toEqual([OPERATIONS["permission.check"].aspect]);
  const first = await client.sessions.operations.list({ sessionId, limit: 1 });
  expect(first.nextCursor).not.toBeNull();
  expect((await client.sessions.operations.list({ sessionId, limit: 1, cursor: first.nextCursor! })).items[0]!.id).not.toBe(first.items[0]!.id);
  const detail = await client.sessions.operations.get({ sessionId, runId: escalated.items[0]!.id });
  expect(detail.attempts.map((attempt) => attempt.status)).toEqual(["low_confidence", "failed"]);
});

test("running the title and the summary operations records a run and changes the session", async () => {
  const { client, sessionId, end } = await setup();
  await expect(client.sessions.operations.run({ sessionId, operation: TITLE })).rejects.toMatchObject({ code: "nothing_to_run" });
  await end("Plan a trip to Lisbon in spring please");
  const titled = await client.sessions.operations.run({ sessionId, operation: TITLE });
  expect(titled.run).toMatchObject({ trigger: "manual", decidedBy: "executor", attemptCount: 1 });
  expect((await client.sessions.get({ sessionId })).session.title).toBe("Plan a trip to Lisbon in");
  const own = await client.sessions.operations.run({ sessionId, operation: TITLE, input: { title: "Mine" } });
  expect(own.run).toMatchObject({ decidedBy: "person", attemptCount: 0 });
  expect((await client.sessions.operations.run({ sessionId, operation: SUMMARY })).result).toMatchObject({ tokensBefore: expect.any(Number) });
  await expect(client.sessions.operations.run({ sessionId, operation: SUMMARY })).rejects.toMatchObject({ code: "nothing_to_run" });
  expect((await client.sessions.operations.list({ sessionId, operation: TITLE })).items.length).toBeGreaterThanOrEqual(3);
});

test.each([
  ["nothing.here", "unknown_operation"],
  [OPERATIONS["memory.extract"].id, "operation_not_runnable"],
])("running %s is refused with %s", async (operation, code) => {
  const { client, sessionId } = await setup();
  await expect(client.sessions.operations.run({ sessionId, operation })).rejects.toMatchObject({ code });
});

test("the usage report groups the operations' spend by aspect and by operation", async () => {
  const { client, sessionId } = await setup();
  await client.sessions.operations.list({ sessionId });
  const byAspect = await client.usage.report({ groupBy: "aspect" });
  expect(byAspect.rows.map((row) => row.key)).toContain(OPERATIONS["permission.check"].aspect);
  const byOperation = await client.usage.report({ groupBy: "operation" });
  expect(byOperation.rows.map((row) => row.key)).toContain(OPERATIONS["permission.check"].id);
});
