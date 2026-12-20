// G66 (offline): a held Council run leaves the session free, then delivers its answer.
import { expect, test } from "bun:test";

import { AiCallerSchema, aiMessageText } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { MemberStatus, RunEventKind, RunPhase, stepRun, type RunEvent, type RunState } from "@agent-harness/plugin-council";

import { goldenLabel } from "../support/Titles";

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await Bun.sleep(25);
  }
  throw new Error("STALE: Council answer did not arrive");
}

test(goldenLabel("G66"), async () => {
  const caller = AiCallerSchema.parse({ id: "council-tester" });
  const gate = Promise.withResolvers<void>();
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["council/runs"] } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["The test answer."] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "council", module: "@agent-harness/plugin-council/Council" },
    ],
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false },
  });
  try {
    const original = host.councilPort;
    const invoked = Promise.withResolvers<void>();
    Object.defineProperty(host, "councilPort", { value: {
      ...original,
      invoke: async (input: Parameters<typeof original.invoke>[0]) => {
        invoked.resolve();
        await gate.promise;
        return original.invoke(input);
      },
    } });
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const result = await host.runCommand({ ...scope, command: "council:run", arguments: { focus: "Check the tradeoffs", members: 2 } });
    expect(result).toMatchObject({ kind: "action", ok: true, message: "Council running" });
    await Promise.race([invoked.promise, Bun.sleep(3000).then(() => { throw new Error("STALE: Council did not start"); })]);
    const chat = await host.startTurn({ ...scope, message: "We can continue chatting." });
    expect(chat.turn).not.toBeNull();

    gate.resolve();
    const answered = await until(async () => {
      const transcript = await host.getTranscript(scope);
      const messages = transcript.items.flatMap((item) => item.messages.map(({ message }) => aiMessageText(message)));
      return messages.some((text) => text.includes("</council_result>")) ? messages : undefined;
    });
    expect(answered.filter((text) => text.includes("</council_result>"))).toEqual([
      expect.stringMatching(/<council_result job="[^"]+">\s*Check the tradeoffs\s*The test answer\./),
    ]);
  } finally {
    gate.resolve();
    await host.dispose();
  }
}, 20_000);

const completed = { status: MemberStatus.Completed, reply: { text: "One reply" } } as const;
const pending = { status: MemberStatus.Pending } as const;
const deliberating = { phase: RunPhase.Deliberating, members: [completed, pending] } as const;
const chairFailed = { phase: RunPhase.Failed, members: [completed], failure: { kind: "chair", attempt: 1 } } as const;
const retried = { phase: RunPhase.Synthesizing, members: [completed], attempt: 2 } as const;

test.each<readonly [string, RunState, RunEvent, number, RunState]>([
  ["deadline with quorum", deliberating, { kind: RunEventKind.Deadline }, 1,
    { phase: RunPhase.Synthesizing, members: [completed, { status: MemberStatus.TimedOut }], attempt: 1 }],
  ["deadline below quorum", deliberating, { kind: RunEventKind.Deadline }, 2,
    { phase: RunPhase.Failed, members: [completed, { status: MemberStatus.TimedOut }], failure: { kind: "quorum" } }],
  ["cancel holds replies", deliberating, { kind: RunEventKind.Canceled }, 1,
    { phase: RunPhase.Canceled, members: [completed, { status: MemberStatus.Canceled }] }],
  ["retry keeps member replies", chairFailed, { kind: RunEventKind.ChairRetried }, 1, retried],
  ["late chair answer", retried, { kind: RunEventKind.ChairCompleted, attempt: 1, answer: { text: "Stale" } }, 1, retried],
])("Council transition: %s", (_label, state, event, minimum, expected) => {
  expect(stepRun(state, event, minimum)).toEqual(expected);
});
