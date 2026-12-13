import { describe, expect, test } from "bun:test";

import { AiCancellation } from "@agent-harness/agent/engine/Step";
import { AiSteering } from "@agent-harness/agent/engine/Steering";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiAgentResponseSchema } from "@agent-harness/agent/Response";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { AiAgentRun } from "@agent-harness/agent/Run";
import type { AiSettle } from "@agent-harness/agent/Run";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { USER } from "./harnessSupport";
import { AT, user } from "./support";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import { SETTINGS } from "./support";

function response(status: "completed" | "canceled" = "completed", seq = 3): AiAgentResponse {
  const first = user("u1");
  return AiAgentResponseSchema.parse({
    id: "t1",
    agent: { id: "a1", name: "a1" },
    status,
    model: "p:m",
    createdAt: AT,
    endedAt: AT,
    seq,
    context: AiAgentContextSchema.parse({
      messages: [first],
      settings: SETTINGS,
      turn: { messages: [first], settings: SETTINGS, turnId: "t1", startedAt: AT },
    }),
  });
}

const event = (seq: number): AiAgentEvent => ({ kind: "turn.started", seq }) as unknown as AiAgentEvent;

/** A run whose driver tells `events` to every sink it is given, then answers `result`. */
function runOf(
  events: readonly AiAgentEvent[],
  result: AiAgentResponse = response(),
  extra: { cancellation?: AiCancellation; later?: Record<string, AiSettle>; steering?: AiSteering; gate?: Promise<void> } = {},
): AiAgentRun {
  return new AiAgentRun(
    "t1",
    async (sinks: readonly AiEventSink[]) => {
      await extra.gate;
      for (const next of events) {
        for (const sink of sinks) {
          await sink(next);
        }
      }
      return result;
    },
    extra.cancellation ?? new AiCancellation(),
    extra.later ?? {},
    extra.steering ?? null,
  );
}

describe("AiAgentRun: await it", () => {
  test("is a value known before it runs: its id is the turn's", () => {
    const run = runOf([]);
    expect(run.id).toBe("t1");
    expect(run.done).toBe(false);
  });

  test("runs once, when first awaited, and awaiting again is the same response", async () => {
    let started = 0;
    const run = new AiAgentRun(
      "t1",
      async () => {
        started += 1;
        return response();
      },
      new AiCancellation(),
    );
    expect(started).toBe(0);
    const first = await run;
    const second = await run;
    expect(first).toBe(second);
    expect(started).toBe(1);
    expect(run.done).toBe(true);
  });

  test("a handler sees every event in order; one attached after the run began is refused", async () => {
    const seen: number[] = [];
    const run = runOf([event(1), event(2)]).onEvent((e) => void seen.push(e.seq));
    await run;
    expect(seen).toEqual([1, 2]);
    expect(() => run.onEvent(() => undefined)).toThrow(/attach handlers before the run starts/);
  });

  test("a filtered subscription hears only its kind, and a kind that does not exist is refused now", async () => {
    const seen: string[] = [];
    const run = runOf([event(1), { kind: "turn.ended", seq: 2 } as unknown as AiAgentEvent]).on("turn.ended", (e) => void seen.push(e.kind));
    await run;
    expect(seen).toEqual(["turn.ended"]);
    expect(() => runOf([]).on("turn.nonsense", () => undefined)).toThrow();
  });

  test("a driver that throws is a rejection of the run, and the same one when read again", async () => {
    const run = new AiAgentRun(
      "t1",
      async () => {
        throw new Error("the graph broke");
      },
      new AiCancellation(),
    );
    await expect(run.then()).rejects.toThrow("the graph broke");
    await expect(run.then()).rejects.toThrow("the graph broke");
  });
});

describe("AiAgentRun: iterate it", () => {
  test("yields every event in seq order, then the response, last", async () => {
    const items: unknown[] = [];
    for await (const item of runOf([event(1), event(2)])) {
      items.push(item);
    }
    expect(items).toHaveLength(3);
    expect((items[0] as AiAgentEvent).seq).toBe(1);
    expect((items[1] as AiAgentEvent).seq).toBe(2);
    expect((items[2] as AiAgentResponse).id).toBe("t1");
  });

  test("a run already running without a queue gives only its response", async () => {
    const run = runOf([event(1)]);
    const response = run.then();
    const items: unknown[] = [];
    for await (const item of run) {
      items.push(item);
    }
    await response;
    expect(items).toHaveLength(1);
    expect((items[0] as AiAgentResponse).id).toBe("t1");
  });

  test("a failure surfaces to the one iterating, after the events it did tell", async () => {
    const run = new AiAgentRun(
      "t1",
      async (sinks) => {
        await sinks[0]?.(event(1));
        throw new Error("broke");
      },
      new AiCancellation(),
    );
    const seen: unknown[] = [];
    await expect(
      (async (): Promise<void> => {
        for await (const item of run) {
          seen.push(item);
        }
      })(),
    ).rejects.toThrow("broke");
    expect(seen).toHaveLength(1);
  });
});

describe("AiAgentRun: cancel it", () => {
  test("asks the run to stop, once: a second ask is refused", () => {
    const cancellation = new AiCancellation();
    const run = runOf([], response(), { cancellation });
    expect(run.cancel("user pressed stop")).toBe(true);
    expect(cancellation.requested).toBe("user pressed stop");
    expect(run.cancel("again")).toBe(false);
  });

  test("a run that has ended cannot be canceled, unless it left side calls running that cancel still stops", async () => {
    const ended = runOf([]);
    await ended;
    expect(ended.cancel()).toBe(false);
    const cancellation = new AiCancellation();
    const withSideCalls = runOf([], response(), { cancellation, later: { settle: async (r) => r } });
    await withSideCalls;
    expect(withSideCalls.cancel("stop them")).toBe(true);
    expect(cancellation.requested).toBe("stop them");
  });
});

describe("AiAgentRun: steer it", () => {
  test("an inject is a user message in the run's inbox, from whoever steered", () => {
    const steering = new AiSteering();
    const run = runOf([], response(), { steering });
    expect(run.inject("and the logs?", { by: USER, ref: "r-1" })).toBe(true);
    expect(steering.has(AiAgentCommandName.Inject)).toBe(true);
    const [steer] = steering.take(AiAgentCommandName.Inject);
    expect(steer).toMatchObject({ command: "inject", by: "ana", ref: "r-1", reason: null });
    expect(steer?.message).toMatchObject({ role: AiRole.USER, caller: USER });
  });

  test("a redirect says why, and a message that is not from the user is refused", () => {
    const steering = new AiSteering();
    const run = runOf([], response(), { steering });
    expect(run.redirect("new goal", "the plan changed")).toBe(true);
    expect(steering.take(AiAgentCommandName.Redirect)[0]).toMatchObject({ command: "redirect", reason: "the plan changed" });
    expect(() => run.inject(aiMessageFromText(AiRole.ASSISTANT, "no"))).toThrow(/a steer is a user message/);
  });

  test("a run that has ended has nothing left to steer: say it in the next turn", async () => {
    const run = runOf([]);
    await run;
    expect(run.inject("late")).toBe(false);
    expect(run.redirect("late")).toBe(false);
  });
});

describe("AiAgentRun: settled", () => {
  test("is the turn's own response when no side call was left running", async () => {
    const result = response();
    expect(await runOf([], result).settled()).toBe(result);
  });

  test("is what the side calls make of it once they are done", async () => {
    const result = response();
    const settled = response("completed", 9);
    const run = runOf([], result, { later: { settle: async () => settled } });
    expect(await run.settled()).toBe(settled);
  });
});
