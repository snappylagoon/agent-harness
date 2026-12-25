import { afterAll, expect, test } from "bun:test";

import { MemoryTurnFeed } from "@agent-harness/sessions/Feed";

import { ANN, call, cleanup, finishedTurn, startServer } from "./Support";

afterAll(cleanup);

test("a stored turn names the last feed seq it holds, a lower bound of the feed's own numbering", async () => {
  const running = await startServer();
  const { sessionId, turnId } = await finishedTurn(running.host);
  const read = await call(running, "GET", `/api/v1/harness/sessions/${sessionId}/transcript`);
  const seqs: number[] = [];
  for await (const line of running.host.followTurn({ caller: ANN, sessionId, turnId })) {
    if (line.e["kind"] !== "feed.end") seqs.push(Number(line.e["seq"]));
  }
  const applied = read.json.data.items[0].turn.last_applied_seq;
  expect(applied).toBeGreaterThan(0);
  expect(seqs).toContain(applied);
}, 60000);

test("a feed channel that starts late, untrimmed, is filled from the stored trace", async () => {
  const feed = new MemoryTurnFeed();
  const attach = feed.attach.bind(feed);
  // What a resumed turn's new channel holds: only the later lines.
  feed.attach = (turnId) => {
    const found = attach(turnId);
    return found === null ? null : { backlog: found.backlog.slice(3), trimmed: false, state: found.state, lagged: false, live: () => found.live(), close: () => found.close() };
  };
  const running = await startServer({ feed });
  const { sessionId, turnId } = await finishedTurn(running.host);
  const seqs: number[] = [];
  for await (const line of running.host.followTurn({ caller: ANN, sessionId, turnId })) {
    if (line.e["kind"] !== "feed.end") seqs.push(Number(line.e["seq"]));
  }
  expect(seqs.slice(0, 4)).toEqual([1, 2, 3, 4]);
}, 60000);
