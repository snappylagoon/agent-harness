import { describe, expect, test } from "bun:test";

import { IDLE_SEND, SendEventType, SendKind, SendStep, reduceSend, runSend } from "@agent-harness/app/screens/sessions/SendSteps";
import type { SendCalls, SendEvent, SendState } from "@agent-harness/app/screens/sessions/SendSteps";
import { AgentError, CLIENT_ERROR_CODES } from "@agent-harness/client-sdk";
import { fileKey, startRequest } from "@agent-harness/app/features/chat/SendSteps";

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
      return { id: file.name, name: file.name, mediaType: "text/plain", sha256: "a".repeat(64) };
    },
    start: async (sessionId) => {
      log.push(`start ${sessionId}`);
      maybeFail("start");
    },
  };
  return { calls, log };
}

describe("runSend", () => {
  test("cancelling an active upload retains an uncertain outcome and cleans its controller", async () => {
    const file = new File(["x"], "cancelled.txt");
    const store: import("@agent-harness/app/features/chat/SendSteps").SendStore = { current: IDLE_SEND };
    let started!: () => void;
    const ready = new Promise<void>((done) => { started = done; });
    const sending = runSend(store, { create: async () => "s", attach: async (_id, _file, signal) => new Promise((_done, reject) => { signal.addEventListener("abort", () => reject(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "aborted" }))); started(); }), start: async () => { throw new Error("must not start"); } }, [file]);
    await ready;
    store.abort!.abort();
    await expect(sending).rejects.toThrow("unknown outcome");
    expect(store.current.kind).toBe(SendKind.Uncertain);
    expect(store.abort).toBeUndefined();
  });
  test("retains distinct same-metadata File receipts across a rejected start", async () => {
    const files = [new File(["one"], "same.txt", { lastModified: 1 }), new File(["two"], "same.txt", { lastModified: 1 })];
    const store = { current: IDLE_SEND as SendState };
    const messages: unknown[] = [];
    let uploads = 0;
    const calls: SendCalls<File> = {
      create: async () => "existing",
      attach: async () => ({ id: `f${++uploads}`, sha256: "a".repeat(64), mediaType: "text/plain", name: "same.txt" }),
      start: async (_id, message) => { messages.push(message); if (messages.length === 1) throw new Error("rejected"); },
    };
    await expect(runSend(store, calls, files, "caption")).rejects.toThrow();
    await runSend(store, calls, files, "caption");
    expect(uploads).toBe(2);
    expect(messages[1]).toEqual({ role: "user", content: [{ kind: "text", text: "caption" }, ...[1, 2].map((number) => ({ kind: "file", mediaType: "text/plain", name: "same", source: { kind: "stored_file", fileId: `f${number}`, sha256: "a".repeat(64) } }))] });
  });

  test("an uncertain upload is retained and cannot be replayed automatically", async () => {
    const file = new File(["data"], "uncertain.txt");
    const store = { current: IDLE_SEND as SendState };
    let uploads = 0;
    const calls: SendCalls<File> = { create: async () => "s", attach: async () => { uploads++; throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "lost acknowledgement" }); }, start: async () => {} };
    await expect(runSend(store, calls, [file], "caption")).rejects.toThrow();
    expect(store.current).toMatchObject({ kind: SendKind.Uncertain, fileKey: fileKey(file) });
    await expect(runSend(store, calls, [file], "caption")).rejects.toThrow("unknown outcome");
    expect(uploads).toBe(1);
    await runSend(store, calls, [], "caption");
    expect(store.current.kind).toBe(SendKind.Idle);
  });

  test("lost start acknowledgement reuses its exact message and idempotency key", async () => {
    const store = { current: IDLE_SEND as SendState };
    const seen: { message: unknown; key: string }[] = [];
    const calls: SendCalls<FakeFile> = { create: async () => "s", attach: async () => { throw new Error("no files expected"); }, start: async (_id, message, key) => { seen.push({ message, key }); if (seen.length === 1) throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "lost start" }); } };
    await expect(runSend(store, calls, [], "original")).rejects.toThrow();
    await runSend(store, calls, [], "different");
    expect(seen).toEqual([{ message: "original", key: seen[0]!.key }, { message: "original", key: seen[0]!.key }]);
  });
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

describe("startRequest", () => {
  const ref = { kind: "skill", id: "review" } as const;
  test.each([
    ["no references, timeline or settings", {}, ["sessionId", "message", "expandCommands"]],
    ["an empty references list is omitted", { references: [] }, ["sessionId", "message", "expandCommands"]],
    ["references are kept", { references: [ref] }, ["sessionId", "message", "expandCommands", "references"]],
    ["a null timeline is omitted", { timelineId: null }, ["sessionId", "message", "expandCommands"]],
    ["a timeline and settings are kept", { timelineId: "t1", settings: {} }, ["sessionId", "message", "expandCommands", "timelineId", "settings"]],
  ] as const)("%s", (_name, extra, keys) => {
    const request = startRequest({ sessionId: "s1", message: "hi", ...extra } as Parameters<typeof startRequest>[0]);
    expect(Object.keys(request).sort()).toEqual([...keys].sort());
    expect(request.expandCommands).toBe(true);
  });
});
