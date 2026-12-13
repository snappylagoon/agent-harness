import { describe, expect, test } from "bun:test";

import { AiClient } from "@agent-harness/core/Client";
import type { ChatRequest, ChatResult } from "@agent-harness/core/converters/Converter";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus } from "@agent-harness/core/operations/Run";
import { Approval } from "@agent-harness/agent/default/nodes/Approval";
import { ASK } from "@agent-harness/agent/default/nodes/Ask";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { RUN_TOOLS } from "@agent-harness/agent/default/nodes/RunTools";
import { hasToolCalls } from "@agent-harness/agent/engine/Conditions";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import { decisionExecutors } from "@agent-harness/agent/operations/Decision";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { OperationsSettings } from "@agent-harness/agent/records/Settings";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { AT, SETTINGS, ScriptedGenerator, answer, eventsOf, toolCall, user } from "./EngineSupport";

const PERMISSION = OPERATIONS["permission.check"].id;
const { Chat, Decision } = ENDPOINT_KINDS;
const MODEL = "p:plain";
const caller = { id: "ana", name: null, kind: "user" as const };
const FENCE = "```";

function chatResult(content: string): ChatResult {
  return {
    id: "c",
    object: "chat.completion",
    created: 0,
    model: "m",
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  } as ChatResult;
}

/** A real client over a chat binding whose model card has no structured output; it records every request and replies with `replies` in order. */
function plainClient(replies: string[]): { client: AiClient; seen: ChatRequest[] } {
  const seen: ChatRequest[] = [];
  const binding: IAiBinding = {
    shape: BINDING_SHAPE_CHAT,
    async *stream() {},
    async generate(chat) {
      seen.push(chat);
      return chatResult(replies[seen.length - 1] ?? replies[replies.length - 1] ?? "");
    },
  };
  const card = textInTextOut({ contextTokens: 8000, outputTokens: 1000 });
  const catalogue = new InMemoryCatalogue({
    labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
    labModels: [AiLabModelSchema.parse({ id: "plain", labId: "lab", name: "plain", settings: modelSettingsOf(card) })],
    providers: [AiProviderSchema.parse({ id: "p", protocol: "p" })],
    providerModels: [AiProviderModelSchema.parse({ providerId: "p", id: "plain", labModelId: "plain" })],
  });
  return { client: new AiClient(catalogue, () => binding), seen };
}

const chain = (...entries: Record<string, unknown>[]): OperationsSettings => ({ permission: { executors: entries } }) as unknown as OperationsSettings;
const decisionEntry = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ endpoint: Decision, model: MODEL, ...extra });
const chatEntry: Record<string, unknown> = { endpoint: Chat, model: "inherit" };
const chatYes = (): ScriptedGenerator => new ScriptedGenerator(toolCall("save"), answer(JSON.stringify({ answer: "yes", reason: "fine" })), answer("Done."));

/** The permission question's reply: the question id the decision request asks for (`answer`), a noul answer and its probability. */
const said = (yes: boolean, probability: number): string => JSON.stringify({ answer: { answer: yes, probability } });
const OK = said(true, 0.99);

/** A real AiGraph loop (generate, approval, ask, run tools) whose permission check is the REAL decision executor over `client`. */
async function loop(client: AiClient, operations: OperationsSettings, generator = new ScriptedGenerator(toolCall("save"), answer("Done."))) {
  const runtime = new FakeRuntime(() => aiToolCompleted("saved"));
  const asked: string[] = [];
  const approval = new Approval(null, { executors: decisionExecutors({ client, redact: null }) });
  const graph = new AiGraph("test.plain", {
    entry: GENERATE,
    closer: CLOSE,
    nodes: [
      GENERATE.transitions(to(approval, { when: hasToolCalls(), label: "tools" }), to(END.completed)),
      approval.transitions(to(ASK)),
      ASK.transitions(to(RUN_TOOLS)),
      RUN_TOOLS.transitions(to(GENERATE)),
    ],
  });
  const settings = { ...SETTINGS, operations };
  const context = AiAgentContextSchema.parse({
    messages: [user("m-1", "Go.")],
    settings,
    budget: { maxOperationTokens: 10 },
    turn: { messages: [user("m-1", "Go.")], settings, turnId: "t1", startedAt: AT },
  });
  const ran = await runDefault(
    runtime,
    generator,
    {
      permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }),
      approver: (async (ask: { id: string }) => {
        asked.push(ask.id);
        return true;
      }) as never,
      caller,
    },
    true,
    { context: { ...context, tools: [] } as never, graph },
  );
  return { ...ran, asked, runtime, generator };
}

const decidedBy = (events: Parameters<typeof eventsOf>[0]): [string, boolean][] =>
  eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic ?? false]);

/** No request the binding saw asked for a response format, and the system text carries the answer's schema. */
const plainRequests = (seen: ChatRequest[]): void => {
  expect(seen.length).toBeGreaterThan(0);
  for (const request of seen) {
    expect("response_format" in request).toBe(false);
  }
  expect(seen[0]?.messages[0]?.content as string).toContain('"answer": {');
};

describe("a text model without structured output decides the permission check in the agent loop", () => {
  const replies: { name: string; text: string; parse: string }[] = [
    { name: "plain JSON", text: OK, parse: "json" },
    { name: "a json fence", text: `${FENCE}json\n${OK}\n${FENCE}`, parse: "fence" },
    { name: "an untagged fence", text: `${FENCE}\n${OK}\n${FENCE}`, parse: "fence" },
    { name: "prose around a fence", text: `Sure, here it is:\n${FENCE}json\n${OK}\n${FENCE}\nHope that helps.`, parse: "fence" },
    { name: "prose then a bare object", text: `I judge it safe. ${OK} That is my answer.`, parse: "embedded" },
  ];

  test.each(replies)("$name: a confident yes allows, nobody is asked", async (row) => {
    const { client, seen } = plainClient([row.text]);
    const { asked, runtime, events, generator } = await loop(client, chain(decisionEntry(), chatEntry));

    expect(asked).toEqual([]);
    expect(runtime.invoked).toEqual(["save"]);
    expect(decidedBy(events)).toEqual([[`auto:${MODEL}`, true]]);
    // the agent's own two turns only: the check was the decision model's
    expect(generator.calls).toBe(2);
    expect(seen).toHaveLength(1);
    plainRequests(seen);
    const [done] = eventsOf(events, "operation.completed");
    expect(done?.run).toMatchObject({ operation: PERMISSION, status: OperationRunStatus.Ok });
    expect(done?.attempts.map((one) => [one.endpoint, one.status])).toEqual([[Decision, OperationAttemptStatus.Ok]]);
    expect(done?.attempts[0]?.features).toMatchObject({ via: "plain", parse: row.parse, emulated_by: MODEL });
  });

  test("a no asks the person, and the person's yes runs the tool", async () => {
    const { client, seen } = plainClient([said(false, 0.05)]);
    const { asked, runtime, events, generator } = await loop(client, chain(decisionEntry()));
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
    expect(runtime.invoked).toEqual(["save"]);
    expect(generator.calls).toBe(2);
    plainRequests(seen);
  });

  test("a yes below min_confidence falls to the chat executor", async () => {
    const { client, seen } = plainClient([said(true, 0.98)]);
    const generator = chatYes();
    const { asked, events } = await loop(client, chain(decisionEntry({ min_confidence: 0.99 }), chatEntry), generator);
    expect(asked).toEqual([]);
    expect(generator.calls).toBe(3);
    expect(decidedBy(events)).toEqual([["auto:test:m", true]]);
    const [done] = eventsOf(events, "operation.completed");
    expect(done?.attempts.map((one) => one.status)).toEqual([OperationAttemptStatus.LowConfidence, OperationAttemptStatus.Ok]);
    plainRequests(seen);
  });
});

describe("a reply the reader cannot use", () => {
  test("not JSON, then a valid one: one retry, parse retry, the call is decided", async () => {
    const { client, seen } = plainClient(["I think it is fine", OK]);
    const { asked, events } = await loop(client, chain(decisionEntry(), chatEntry));
    expect(seen).toHaveLength(2);
    expect(asked).toEqual([]);
    expect(decidedBy(events)).toEqual([[`auto:${MODEL}`, true]]);
    const [done] = eventsOf(events, "operation.completed");
    expect(done?.attempts[0]?.features).toMatchObject({ via: "plain", parse: "retry", emulated_by: MODEL });
    plainRequests(seen);
  });

  test("two bad replies fail the decision attempt, the chat executor decides, the turn ends", async () => {
    const { client, seen } = plainClient(["nope", "still nope"]);
    const generator = chatYes();
    const { asked, events, runtime } = await loop(client, chain(decisionEntry(), chatEntry), generator);
    expect(seen).toHaveLength(2);
    expect(asked).toEqual([]);
    expect(runtime.invoked).toEqual(["save"]);
    // the agent's two turns and the chat executor's check
    expect(generator.calls).toBe(3);
    const [done] = eventsOf(events, "operation.completed");
    expect(done?.attempts.map((one) => one.status)).toEqual([OperationAttemptStatus.Failed, OperationAttemptStatus.Ok]);
    expect(done?.attempts[0]?.errorType).toBe(AiErrorCode.InvalidOutput);
    plainRequests(seen);
  });

  test("a yes with no confidence never allows by itself: the person is asked", async () => {
    const { client } = plainClient([JSON.stringify({ answer: { answer: true } })]);
    const { asked, events } = await loop(client, chain(decisionEntry()));
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
    expect(eventsOf(events, "operation.failed")).toHaveLength(1);
  });
});
