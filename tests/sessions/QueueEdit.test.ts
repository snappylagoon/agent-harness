import { describe, expect, test } from "bun:test";

import { HarnessId } from "@agent-harness/core";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { Session } from "@agent-harness/sessions/records/index";
import { requestEditedAt, requestPromotedAt, SessionRequestDisposition, SessionRequestKind, SessionRequestState } from "@agent-harness/sessions/records/index";
import type { QueueEvent } from "@agent-harness/sessions/Events";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listQueue, sendMessage, withdrawRequest } from "@agent-harness/sessions/services/SessionQueue";
import {
  beginQueueEdit,
  cancelQueueEdit,
  commitQueueEdit,
  moveQueued,
  promoteRequest,
  releaseExpiredLeases,
} from "@agent-harness/sessions/services/SessionQueueEdit";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import { runtimeWithRuns } from "../agent/harnessSupport";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, bob, freshEnv } from "./ServicesCSupport";

async function busy() {
  const { runtime } = runtimeWithRuns();
  const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("a"), answer("b"));
  const world = await freshEnv(generator, { tools: runtime, settings: { wait: { suspend: true } } });
  const events: QueueEvent[] = [];
  const env = { ...world.env, onQueueEvent: (event: QueueEvent) => void events.push(event) };
  const first = await generate(env, { caller: ann, sessionId: world.session.id, message: "note it" });
  const ids: string[] = [];
  for (const text of ["one", "two", "three"]) {
    ids.push((await sendMessage(env, { caller: ann, sessionId: world.session.id, message: text })).request.id);
  }
  const of = { caller: ann, sessionId: world.session.id };
  const endTurn = async () => await requestCancel(env, { ...of, turnId: first.turn.id });
  const states = async () => Object.fromEntries((await world.uow.requests.ofSession(world.session.id)).map((r) => [r.id, r.state]));
  return { ...world, env, events, ids, of, endTurn, states, turnId: first.turn.id };
}
type World = Awaited<ReturnType<typeof busy>>;

test.each([HarnessId.Codex, HarnessId.Antigravity, HarnessId.Grok])("promotes a queued message for %s", async harness => {
  const w = await busy();
  const turn = (await w.uow.turns.get(w.turnId))!;
  turn.harness = harness;
  await w.uow.turns.save(turn);
  const { request } = await promoteRequest(w.env, { ...w.of, requestId: w.ids[0]! });
  expect(request.kind).toBe(SessionRequestKind.Steer);
});

const text = (request: { content: { content: readonly { kind: string; text?: string }[] } }): string =>
  request.content.content.map((block) => block.text ?? "").join("");

describe("promote: a queued message becomes a steer in one step", () => {
  const refused: readonly (readonly [string, string, (w: World) => Promise<unknown>])[] = [
    ["an unknown request", "request_not_found", (w) => promoteRequest(w.env, { ...w.of, requestId: "nope" })],
    ["a session the caller cannot see", "session_not_found", (w) => promoteRequest(w.env, { caller: bob, sessionId: w.session.id, requestId: w.ids[0]! })],
    [
      "a request that is not waiting",
      "request_not_queued",
      async (w) => {
        await withdrawRequest(w.env, { ...w.of, requestId: w.ids[0]! });
        return await promoteRequest(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
    [
      "a request being edited",
      "queue_locked",
      async (w) => {
        await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        return await promoteRequest(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
    [
      "no turn in flight (it will be the next turn)",
      "nothing_to_steer",
      async (w) => {
        const lease = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        await w.endTurn();
        expect(lease.leaseId).toBeTruthy();
        return await promoteRequest(w.env, { ...w.of, requestId: w.ids[1]! });
      },
    ],
    [
      "a turn whose harness takes no steer",
      "not_steerable",
      async (w) => {
        const turn = (await w.uow.turns.get(w.turnId))!;
        turn.harness = "claude_code";
        await w.uow.turns.save(turn);
        return await promoteRequest(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
  ];
  test.each(refused)("%s is refused: %s", async (_name, code, run) => {
    const w = await busy();
    await expect(run(w)).rejects.toMatchObject({ code });
  });

  test("the row is reused: same id, text and place; now a queued steer, wakes the turn, and a retry returns it as it is", async () => {
    const poked: string[] = [];
    const w = await busy();
    const env = { ...w.env, wakeups: { poke: (id: string) => void poked.push(id), event: () => ({ wait: async () => undefined, clear: () => undefined }) } as unknown as NonNullable<World["env"]["wakeups"]> };
    const before = (await w.uow.requests.get(w.ids[1]!))!;
    const { request } = await promoteRequest(env, { ...w.of, requestId: w.ids[1]! });
    expect(request).toMatchObject({
      id: before.id,
      seq: before.seq,
      idempotencyKey: before.idempotencyKey,
      kind: SessionRequestKind.Steer,
      disposition: SessionRequestDisposition.Inject,
      state: SessionRequestState.Queued,
    });
    expect(text(request)).toBe("two");
    expect(requestPromotedAt(request)).not.toBeNull();
    await w.uow.commit();
    expect(poked).toEqual([w.turnId]);
    const action = await w.uow.turnActions.latest(w.turnId, "steer");
    expect(action).toMatchObject({ kind: "steer", requestId: w.ids[1] });
    const again = await promoteRequest(env, { ...w.of, requestId: w.ids[1]! });
    expect(again.request).toEqual(request);
    expect(w.events.map((e) => e.kind)).toEqual(["request.promoted"]);
  });
});

describe("the edit lease", () => {
  const rejects: readonly (readonly [string, string, (w: World) => Promise<unknown>])[] = [
    [
      "a second begin without the lease id",
      "queue_locked",
      async (w) => {
        await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        return await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[1]! });
      },
    ],
    [
      "a renewal with another lease id",
      "queue_locked",
      async (w) => {
        await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        return await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId: "other" });
      },
    ],
    ["a renewal of a lease that is gone", "queue_lease_lost", (w) => beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId: "gone" })],
    [
      "a renewal after the time",
      "queue_lease_expired",
      async (w) => {
        const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        w.clock.advance(121);
        return await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId });
      },
    ],
    [
      "a commit after the time (the text is the caller's to keep)",
      "queue_lease_expired",
      async (w) => {
        const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        w.clock.advance(121);
        return await commitQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId, message: "late" });
      },
    ],
    ["a commit with no lease", "queue_lease_lost", (w) => commitQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId: "none", message: "x" })],
    [
      "an empty commit",
      "empty_user_message",
      async (w) => {
        const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        return await commitQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId, message: "   " });
      },
    ],
    [
      "a begin on a steer",
      "not_editable",
      async (w) => {
        await promoteRequest(w.env, { ...w.of, requestId: w.ids[0]! });
        return await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
    [
      "a begin on a request that is not waiting",
      "request_not_queued",
      async (w) => {
        await withdrawRequest(w.env, { ...w.of, requestId: w.ids[0]! });
        return await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
    [
      "a delete of the request being edited",
      "queue_locked",
      async (w) => {
        await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
        return await withdrawRequest(w.env, { ...w.of, requestId: w.ids[0]! });
      },
    ],
  ];
  test.each(rejects)("%s is refused: %s", async (_name, code, run) => {
    const w = await busy();
    await expect(run(w)).rejects.toMatchObject({ code });
  });

  test("a renewal by the holder extends the time", async () => {
    const w = await busy();
    const first = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    w.clock.advance(100);
    const renewed = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId: first.leaseId });
    expect(renewed.leaseId).toBe(first.leaseId);
    expect(renewed.expiresAt.getTime() - first.expiresAt.getTime()).toBe(100_000);
    w.clock.advance(100);
    expect((await listQueue(w.env, w.of)).lease).not.toBeNull();
  });

  test("a delete of another item is allowed while one is edited", async () => {
    const w = await busy();
    await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    expect((await withdrawRequest(w.env, { ...w.of, requestId: w.ids[1]! })).withdrawn).toBe(true);
  });

  test("the list says who holds the lease, and none once it ran out", async () => {
    const w = await busy();
    await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    expect((await listQueue(w.env, w.of)).lease).toMatchObject({ requestId: w.ids[0], holder: "ann" });
    w.clock.advance(121);
    expect((await listQueue(w.env, w.of)).lease).toBeNull();
  });
});

describe("commit and cancel", () => {
  test("commit replaces the text in place (id, place, key kept), sets edited_at, releases, and a retry finds it done", async () => {
    const w = await busy();
    const before = (await w.uow.requests.get(w.ids[1]!))!;
    const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[1]! });
    const done = await commitQueueEdit(w.env, { ...w.of, requestId: w.ids[1]!, leaseId, message: "two, changed" });
    expect(done.request).toMatchObject({ id: before.id, seq: before.seq, idempotencyKey: before.idempotencyKey, state: SessionRequestState.Queued });
    expect(text(done.request)).toBe("two, changed");
    expect(requestEditedAt(done.request)).not.toBeNull();
    expect((await listQueue(w.env, w.of)).lease).toBeNull();
    const retry = await commitQueueEdit(w.env, { ...w.of, requestId: w.ids[1]!, leaseId, message: "two, changed" });
    expect(text(retry.request)).toBe("two, changed");
    expect(w.events.map((e) => e.kind)).toEqual(["request.edit_started", "request.updated", "request.edit_ended"]);
  });

  test("cancel releases, changes nothing, and is idempotent", async () => {
    const w = await busy();
    const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    expect((await cancelQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId })).released).toBe(true);
    expect((await cancelQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId })).released).toBe(false);
    expect(text((await w.uow.requests.get(w.ids[0]!))!)).toBe("one");
    expect(w.events.map((e) => (e.kind === "request.edit_ended" ? e.outcome : e.kind))).toEqual(["request.edit_started", "cancelled"]);
  });
});

describe("the drain is held while a lease lives", () => {
  const pending = async (w: World) => (await w.uow.turns.current(w.session.id))?.state ?? null;

  test("the turn ends while leased: nothing drains until the release, then the queue drains once", async () => {
    const w = await busy();
    const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    await w.endTurn();
    expect(await pending(w)).toBeNull();
    const held = await w.states();
    expect(w.ids.map((id) => held[id])).toEqual(["queued", "queued", "queued"]);
    const released = await cancelQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId });
    expect(released.turn?.state).toBe("pending");
    const states = Object.values(await w.states());
    expect(states.filter((s) => s === SessionRequestState.Applied)).toHaveLength(1);
    expect(states.filter((s) => s === SessionRequestState.Queued)).toHaveLength(2);
  });

  test("a message sent to an idle session while leased waits", async () => {
    const w = await busy();
    await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    await w.endTurn();
    const sent = await sendMessage(w.env, { ...w.of, message: "four" });
    expect(sent).toMatchObject({ queued: true, turn: null });
  });

  test("an expired lease is ignored by the drain and removed", async () => {
    const w = await busy();
    await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    w.clock.advance(121);
    await w.endTurn();
    expect(await pending(w)).toBe("pending");
    expect(await w.uow.queueLeases.ofSession(w.session.id)).toBeNull();
    expect(w.events.map((e) => (e.kind === "request.edit_ended" ? e.outcome : e.kind))).toEqual(["request.edit_started", "expired"]);
  });

  test("the sweep drains an idle session whose lease ran out", async () => {
    const w = await busy();
    await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    await w.endTurn();
    expect(await releaseExpiredLeases(w.env)).toEqual({ turns: [] });
    w.clock.advance(121);
    const swept = await releaseExpiredLeases(w.env);
    expect(swept.turns).toHaveLength(1);
    expect(await w.uow.queueLeases.ofSession(w.session.id)).toBeNull();
  });

  test("the drain takes the edited text", async () => {
    const w = await busy();
    const { leaseId } = await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[0]! });
    await commitQueueEdit(w.env, { ...w.of, requestId: w.ids[0]!, leaseId, message: "uno" });
    await w.endTurn();
    const turn = (await w.uow.turns.current(w.session.id))!;
    expect(JSON.stringify(turn.request)).toContain("uno");
  });
});

describe("move: one queued message goes before another, or last", () => {
  const order = async (w: World) => (await w.uow.requests.queued(w.session.id)).map((r) => w.ids.indexOf(r.id));
  const placed: readonly (readonly [string, number, number | null, readonly number[]])[] = [
    ["the last before the first", 2, 0, [2, 0, 1]],
    ["the first before the last", 0, 2, [1, 0, 2]],
    ["the first to the end", 0, null, [1, 2, 0]],
    ["the last to the end (no change)", 2, null, [0, 1, 2]],
    ["a message before itself (no change)", 1, 1, [0, 1, 2]],
  ];
  test.each(placed)("%s", async (_name, which, before, expected) => {
    const w = await busy();
    const seats = (await w.uow.requests.queued(w.session.id)).map((r) => r.seq);
    await moveQueued(w.env, { ...w.of, requestId: w.ids[which]!, beforeRequestId: before === null ? null : w.ids[before]! });
    expect(await order(w)).toEqual([...expected]);
    expect((await w.uow.requests.queued(w.session.id)).map((r) => r.seq)).toEqual(seats);
  });

  const refused: readonly (readonly [string, string, (w: World) => Promise<unknown>])[] = [
    ["an unknown request", "request_not_found", (w) => moveQueued(w.env, { ...w.of, requestId: "nope", beforeRequestId: null })],
    [
      "a request that left the queue",
      "request_not_queued",
      async (w) => {
        await withdrawRequest(w.env, { ...w.of, requestId: w.ids[0]! });
        return await moveQueued(w.env, { ...w.of, requestId: w.ids[0]!, beforeRequestId: null });
      },
    ],
    [
      "a target that left the queue",
      "request_not_queued",
      async (w) => {
        await withdrawRequest(w.env, { ...w.of, requestId: w.ids[1]! });
        return await moveQueued(w.env, { ...w.of, requestId: w.ids[0]!, beforeRequestId: w.ids[1]! });
      },
    ],
    [
      "a queue being edited",
      "queue_locked",
      async (w) => {
        await beginQueueEdit(w.env, { ...w.of, requestId: w.ids[1]! });
        return await moveQueued(w.env, { ...w.of, requestId: w.ids[0]!, beforeRequestId: null });
      },
    ],
  ];
  test.each(refused)("%s is refused: %s", async (_name, code, run) => {
    const w = await busy();
    await expect(run(w)).rejects.toMatchObject({ code });
  });

  type Caller = Parameters<OwnerOnly["canView"]>[0];
  const shared = (admin: boolean) =>
    new (class extends OwnerOnly {
      override canView(caller: Caller, session: Session) {
        return caller.id === "bob" || super.canView(caller, session);
      }
      override canRun(caller: Caller, session: Session) {
        return caller.id === "bob" || super.canRun(caller, session);
      }
      override canAdmin(caller: Caller, session: Session) {
        return caller.id === "ann" || (admin && caller.id === "bob");
      }
    })();
  const rights: readonly (readonly [string, boolean, boolean, boolean])[] = [
    ["bob moves his own message", false, true, true],
    ["bob moves ann's message without admin", false, false, false],
    ["bob moves ann's message as admin", true, false, true],
  ];
  test.each(rights)("%s", async (_name, admin, own, allowed) => {
    const w = await busy();
    const env = { ...w.env, access: shared(admin) };
    const bobs = (await sendMessage(env, { caller: bob, sessionId: w.session.id, message: "bob's" })).request.id;
    const run = moveQueued(env, { caller: bob, sessionId: w.session.id, requestId: own ? bobs : w.ids[0]!, beforeRequestId: own ? w.ids[0]! : null });
    if (allowed) {
      await expect(run).resolves.toEqual({ moved: true });
    } else {
      await expect(run).rejects.toMatchObject({ code: "request_not_found" });
    }
  });
});
