import { describe, expect, test } from "bun:test";

import { IDLE_SEND, SendEventType, SendKind, SendStep, reduceSend, runSend } from "@agent-harness/app/screens/sessions/SendSteps";
import type { SendCalls, SendEvent, SendState } from "@agent-harness/app/screens/sessions/SendSteps";

// The three calls of a first message (create, attach, start): the machine, and a retry that resumes at the failed step.

type FakeFile = { name: string; size: number };
const a: FakeFile = { name: "a.txt", size: 1 };
const b: FakeFile = { name: "b.txt", size: 2 };

/** Fake calls that count what they were asked and fail where told (once per entry, in order). */
function fake(failures: readonly ("create" | "attach:a.txt" | "attach:b.txt" | "start")[] = []) {
  const log: string[] = [];
  const left = [...failures];
  const maybeFail = (what: (typeof failures)[number]): void => {
    const at = left.indexOf(what);
    if (at >= 0) {
      left.splice(at, 1);
      throw new Error(`${what} failed`);
    }
  };
  const calls: SendCalls<FakeFile> = {
    create: async () => {
      log.push("create");
      maybeFail("create");
      return "s1";
    },
    attach: async (sessionId, file) => {
      log.push(`attach ${sessionId} ${file.name}`);
      maybeFail(`attach:${file.name}` as "attach:a.txt");
    },
    start: async (sessionId) => {
      log.push(`start ${sessionId}`);
      maybeFail("start");
    },
  };
  return { calls, log };
}

describe("runSend", () => {
  test("a clean run creates, attaches each file in order, starts, and ends Idle", async () => {
    const { calls, log } = fake();
    const store = { current: IDLE_SEND };
    expect(await runSend(store, calls, [a, b])).toBe("s1");
    expect(log).toEqual(["create", "attach s1 a.txt", "attach s1 b.txt", "start s1"]);
    expect(store.current).toEqual(IDLE_SEND);
  });

  test.each([
    ["create fails: the retry creates once more", ["create"], 2, ["create", "create", "attach s1 a.txt", "attach s1 b.txt", "start s1"]],
    ["the second file fails: the retry keeps the session and the first file", ["attach:b.txt"], 2, ["create", "attach s1 a.txt", "attach s1 b.txt", "attach s1 b.txt", "start s1"]],
    ["the turn fails to start: the retry only starts it again (no second session, no second attach)", ["start"], 2, ["create", "attach s1 a.txt", "attach s1 b.txt", "start s1", "start s1"]],
  ] as const)("%s", async (_name, failures, attempts, expected) => {
    const { calls, log } = fake(failures);
    const store = { current: IDLE_SEND as SendState };
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const result = runSend(store, calls, [a, b]);
      if (attempt < attempts) {
        await expect(result).rejects.toThrow("failed");
        expect(store.current.kind).toBe(SendKind.Failed);
      } else {
        expect(await result).toBe("s1");
      }
    }
    expect(log).toEqual([...expected]);
    expect(log.filter((line) => line === "create").length).toBe(failures[0] === "create" ? 2 : 1);
  });

  test("a second submit while one is in flight does nothing", async () => {
    const { calls, log } = fake();
    const store = { current: IDLE_SEND as SendState };
    const first = runSend(store, calls, [a]);
    expect(await runSend(store, calls, [a])).toBeNull();
    expect(await first).toBe("s1");
    expect(log.filter((line) => line === "create")).toHaveLength(1);
  });

  test("a retry with other files attaches only the ones not yet attached", async () => {
    const { calls, log } = fake(["start"]);
    const store = { current: IDLE_SEND as SendState };
    await expect(runSend(store, calls, [a])).rejects.toThrow();
    await runSend(store, calls, [a, b]);
    expect(log).toEqual(["create", "attach s1 a.txt", "start s1", "attach s1 b.txt", "start s1"]);
  });
});

describe("reduceSend", () => {
  const failed = (step: (typeof SendStep)[keyof typeof SendStep]): SendState => ({ kind: SendKind.Failed, step, sessionId: step === SendStep.Create ? null : "s1", attached: ["k"], error: "x" });
  test.each([
    ["Idle + Begin", IDLE_SEND, { type: SendEventType.Begin }, SendKind.Creating],
    ["Creating + Begin (a double click) keeps it", { kind: SendKind.Creating } as SendState, { type: SendEventType.Begin }, SendKind.Creating],
    ["Failed(create) + Begin resumes creating", failed(SendStep.Create), { type: SendEventType.Begin }, SendKind.Creating],
    ["Failed(attach) + Begin resumes attaching", failed(SendStep.Attach), { type: SendEventType.Begin }, SendKind.Attaching],
    ["Failed(start) + Begin resumes starting", failed(SendStep.Start), { type: SendEventType.Begin }, SendKind.Starting],
    ["a late Created after a failure is ignored", failed(SendStep.Create), { type: SendEventType.Created, sessionId: "s2" }, SendKind.Failed],
    ["Started ends Idle", { kind: SendKind.Starting, sessionId: "s1", attached: [] } as SendState, { type: SendEventType.Started }, SendKind.Idle],
    ["Failed on Idle is ignored", IDLE_SEND, { type: SendEventType.Failed, error: "x" }, SendKind.Idle],
  ] as const)("%s", (_name, state, event, expected) => {
    expect(reduceSend(state as SendState, event as SendEvent).kind).toBe(expected);
  });
});
