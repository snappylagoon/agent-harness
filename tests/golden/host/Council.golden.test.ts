// G66 (offline): a held Council run leaves the session free, then delivers its answer.
import { expect, test } from "bun:test";

import { AiCallerSchema, aiMessageText, newId } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { CouncilQuestionStatus, MemberKind, MemberStatus, RunEventKind, RunPhase, stepRun, type CouncilRun, type RunEvent, type RunState } from "@agent-harness/plugin-council";
import { sessionTurnStateTerminal } from "@agent-harness/sessions";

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

const caller = AiCallerSchema.parse({ id: "council-tester" });

const openCouncilHost = () => createHost({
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

test(goldenLabel("G66"), async () => {
  const gate = Promise.withResolvers<void>();
  const host = await openCouncilHost();
  try {
    const original = host.councilPort;
    const invoked = Promise.withResolvers<void>();
    const prompts: string[] = [];
    Object.defineProperty(host, "councilPort", { value: {
      ...original,
      invoke: async (input: Parameters<typeof original.invoke>[0]) => {
        prompts.push(input.prompt);
        invoked.resolve();
        await gate.promise;
        return original.invoke(input);
      },
    } });
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    await host.startTurn({ ...scope, message: "Private conversation marker" });
    await until(async () => {
      const transcript = await host.getTranscript(scope);
      return transcript.items.some((item) => sessionTurnStateTerminal(item.turn.state)
        && item.messages.some(({ message }) => aiMessageText(message) === "Private conversation marker")) ? true : undefined;
    });
    const argumentsForRun = { focus: "Check the tradeoffs", context: "Selected design notes", members: 2, request_id: newId() };
    expect(await host.runCommand({ ...scope, command: "council" })).toMatchObject({ kind: "action", ok: false });
    await expect(host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun })).rejects.toThrow();
    expect(prompts).toEqual([]);
    const result = await host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun, confirmed: true });
    expect(result).toMatchObject({ kind: "action", ok: true, message: "Council running" });
    expect(await host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun, confirmed: true })).toEqual(result);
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
    expect(prompts.map((prompt) => JSON.parse(prompt))).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({
      question: "Check the tradeoffs", context: "Selected design notes",
    })));
    expect(prompts.join("\n")).not.toContain("Private conversation marker");
  } finally {
    gate.resolve();
    await host.dispose();
  }
}, 20_000);

test("Council can deliver the first entry in a new chat", async () => {
  const host = await openCouncilHost();
  try {
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const result = await host.runCommand({ ...scope, command: "council:run", confirmed: true, arguments: { focus: "Check the deployment", members: 1 } });
    expect(result).toMatchObject({ ok: true });
    const first = await until(async () => (await host.getTranscript(scope)).items[0]);
    expect(first.messages.map(({ message }) => aiMessageText(message)).join("\n")).toContain("</council_result>");
  } finally {
    await host.dispose();
  }
}, 20_000);

test("a Council question waits for its targeted reply while the chat stays available", async () => {
  const host = await openCouncilHost();
  try {
    const port = host.councilPort;
    Object.defineProperty(host, "councilPort", { value: {
      ...port,
      invoke: async (input: Parameters<typeof port.invoke>[0]) => input.member.kind === MemberKind.Agent
        ? { text: await input.ask!("Which environment?", null, input.signal) }
        : { text: input.prompt.includes("Use staging") ? "Check staging" : "Before the reply" },
    } });
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const result = await host.runCommand({ ...scope, command: "council:run", confirmed: true, arguments: { preset: "code-plan", members: 1, focus: "Check the deployment" } });
    if (result.kind !== "action" || !result.ok || result.effects[0] === undefined) throw new Error("Council did not start");
    const runId = result.effects[0];
    const readRun = async () => (await host.pluginDataGet({ caller, plugin: "council", collection: "runs", scopeKind: "session", scopeId: session.id, id: runId })).data as unknown as CouncilRun;
    const pending = await until(async () => (await readRun()).questions?.find((one) => one.status === CouncilQuestionStatus.Pending));
    expect(await host.startTurn({ ...scope, message: "Meanwhile, discuss another topic." })).toMatchObject({ turn: expect.anything() });
    const args = { run: runId, question: pending.id, text: "Use staging" };
    expect(await host.runCommand({ ...scope, command: "council:reply", arguments: args })).toMatchObject({ ok: true });
    await until(async () => {
      const { state } = await readRun();
      return state.phase === RunPhase.Completed && state.delivery === "delivered" ? state : undefined;
    }).then((state) => expect(state.answer.text).toBe("Check staging"));
    expect(await host.runCommand({ ...scope, command: "council:reply", arguments: args })).toMatchObject({ ok: false });
  } finally {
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
