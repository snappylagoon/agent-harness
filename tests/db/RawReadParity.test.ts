import { beforeAll, afterAll, expect, test } from "bun:test";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AiToolErrorKind } from "@agent-harness/agent/tools/Contract";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { SessionTurnState, sessionMessageOf, sessionToolCallOf, type SessionMessage, type SessionToolCall } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { openStorage } from "@agent-harness/storage/Storage";
import type { IStorage } from "@agent-harness/storage/Storage";
import { SessionMessageEntity, SessionToolCallEntity } from "@agent-harness/storage/orm/mikro/Entities";
import { rawRowMapper } from "@agent-harness/storage/orm/mikro/RawRows";
import type { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";

import { seedSession, seedTurn, toolCall } from "./support";

const unitOf = (uow: ISessionUnitOfWork): MikroUnit => (uow as unknown as { unit: MikroUnit }).unit;

const oldMessages = async (unit: MikroUnit, turnIds: readonly string[]): Promise<SessionMessage[]> => {
  if (turnIds.length === 0) return [];
  const rows = await unit.rows<SessionMessage>(SessionMessageEntity, { turnId: { $in: [...turnIds] } }, { orderBy: { sequence: "asc" } });
  const place = new Map(turnIds.map((turnId, index) => [turnId, index] as const));
  return rows.sort((a, b) => (place.get(a.turnId) ?? 0) - (place.get(b.turnId) ?? 0) || a.sequence - b.sequence);
};

const oldCalls = async (unit: MikroUnit, turnIds: readonly string[]): Promise<SessionToolCall[]> => {
  if (turnIds.length === 0) return [];
  const rows = await unit.rows<SessionToolCall>(SessionToolCallEntity, { turnId: { $in: [...turnIds] } });
  const place = new Map(turnIds.map((turnId, index) => [turnId, index] as const));
  return rows.sort((a, b) => (place.get(a.turnId) ?? 0) - (place.get(b.turnId) ?? 0) || (a.callId < b.callId ? -1 : a.callId > b.callId ? 1 : 0));
};

let storage: IStorage;
let turns: string[] = [];
let emptyTurn = "";
let manyTurns: string[] = [];

const message = (id: string, role: AiRole, text: string) => AiMessageSchema.parse({ id, role, content: [{ kind: "text", text }] });

beforeAll(async () => {
  storage = await openStorage("libsql::memory:");
  await storage.createSchema();
  const uow = await storage.unitOfWork();
  const { session, timeline } = await seedSession(uow);
  const roles = [AiRole.USER, AiRole.ASSISTANT];
  for (let depth = 1; depth <= 3; depth += 1) {
    const turn = await seedTurn(uow, session, timeline, depth, { state: SessionTurnState.FinalAnswer });
    turns.push(turn.id);
    for (let index = 0; index < 4; index += 1) {
      const record = sessionMessageOf(turn.id, index, message(`m-${depth}-${index}`, roles[(index + depth - 1) % 2]!, `text "${depth}" \u00e9 ${index}`));
      record.createdAt = index === 3 ? null : new Date(1_700_000_000_000 + depth * 1000 + index);
      await uow.messages.append(record);
    }
    const states = [AiToolCallState.Pending, AiToolCallState.Succeeded, AiToolCallState.Failed];
    for (const [index, state] of states.entries()) {
      const outcome = [{ deadline: new Date(1_800_000_000_000) }, { result: { kind: "tool_result", toolUseId: `use-c-${depth}-1`, output: "ok", isError: false }, resultMessageId: "m-r" }, { error: { kind: AiToolErrorKind.Input, code: "bad", message: "bad input", retryable: false } }][index]!;
      const init = { state, ...outcome };
      const record = sessionToolCallOf(turn.id, toolCall(`c-${depth}-${index}`, init), index === 2 ? `c-${depth}-1` : null);
      record.parkedToken = index === 0 ? `park-${depth}` : null;
      await uow.toolCalls.add(record);
    }
  }
  emptyTurn = (await seedTurn(uow, session, timeline, 4, { state: SessionTurnState.FinalAnswer })).id;
  manyTurns = [...turns];
  for (let depth = 5; depth < 5 + 620; depth += 1) manyTurns.push((await seedTurn(uow, session, timeline, depth, { state: SessionTurnState.FinalAnswer })).id);
  await uow.messages.append(sessionMessageOf(manyTurns.at(-1)!, 0, message("m-last", AiRole.USER, "last")));
  await uow.toolCalls.add(sessionToolCallOf(manyTurns.at(-1)!, toolCall("c-last")));
  await uow.commit();
}, 60_000);

afterAll(async () => {
  await storage.close();
});

test("subagent task lookup returns only the earliest user per turn across batches", async () => {
  const uow = await storage.unitOfWork();
  const rows = await uow.messages.firstUserOfTurns([emptyTurn, ...manyTurns]);
  expect(rows.map((row) => row.message.id).sort()).toEqual(["m-1-0", "m-2-1", "m-3-0", "m-last"]);
  await uow.commit();
});

const inputs: readonly [string, () => string[]][] = [
  ["one turn", () => [turns[1]!]],
  ["several turns in unsorted argument order", () => [turns[2]!, turns[0]!, turns[1]!]],
  ["an unknown turn id", () => ["no-such-turn"]],
  ["a known and an unknown turn id", () => [turns[0]!, "no-such-turn"]],
  ["an empty list", () => []],
  ["a turn with no rows", () => [emptyTurn]],
  ["a duplicated turn id", () => [turns[0]!, turns[1]!, turns[0]!]],
  ["more than 500 turn ids (chunk boundary)", () => [...manyTurns].reverse()],
];

for (const [name, input] of inputs) {
  test(`raw message read equals the ORM read: ${name}`, async () => {
    const uow = await storage.unitOfWork();
    const ids = input();
    expect(await uow.messages.ofTurns(ids)).toEqual(await oldMessages(unitOf(uow), ids));
    await uow.commit();
  });

  test(`raw tool call read equals the ORM read: ${name}`, async () => {
    const uow = await storage.unitOfWork();
    const ids = input();
    expect(await uow.toolCalls.ofTurns(ids)).toEqual(await oldCalls(unitOf(uow), ids));
    await uow.commit();
  });
}

test("the raw read returns real rows, not an empty list", async () => {
  const uow = await storage.unitOfWork();
  expect((await uow.messages.ofTurns(turns)).length).toBe(12);
  expect((await uow.toolCalls.ofTurns(turns)).length).toBe(9);
  await uow.commit();
});

test("tool calls of one turn equal the ORM read in call id order", async () => {
  const uow = await storage.unitOfWork();
  const expected = (await oldCalls(unitOf(uow), [turns[0]!]));
  expect(await uow.toolCalls.ofTurn(turns[0]!)).toEqual(expected);
  await uow.commit();
});

test("a read inside an uncommitted write unit sees the uncommitted rows", async () => {
  const uow = await storage.unitOfWork();
  await uow.messages.append(sessionMessageOf(turns[0]!, 99, message("m-new", AiRole.USER, "uncommitted")));
  const raw = await uow.messages.ofTurns([turns[0]!]);
  expect(raw.at(-1)?.id).toBe("m-new");
  expect(raw).toEqual(await oldMessages(unitOf(uow), [turns[0]!]));
  await uow.rollback();
});

test("the mappers cover every column of both tables", async () => {
  const mikro = (storage as MikroStorage).mikro;
  const tables = [
    ["session_messages", SessionMessageEntity],
    ["session_tool_calls", SessionToolCallEntity],
  ] as const;
  for (const [table, entity] of tables) {
    const info = await mikro.em.getConnection().execute(`pragma table_info("${table}")`) as { name: string }[];
    const mapped = rawRowMapper(mikro.em.fork(), entity).columns.map((one) => one.column).sort();
    expect(mapped).toEqual(info.map((column) => column.name).sort());
  }
});
