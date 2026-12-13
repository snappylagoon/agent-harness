import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core";
import type { OperationId } from "@agent-harness/core";
import { aiMessageExtensions } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import { operationPurpose } from "@agent-harness/core/operations/Run";
import { AiAgent } from "@agent-harness/agent/Agent";
import { conversationGraph } from "@agent-harness/agent/default/graphs/index";
import { OperationAttemptStatus, OperationEventKind, OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { Afterwards, Alongside, Classify, Decide, FactExtraction, FirstTitle, MemoryRecall, Title, TurnSummary } from "@agent-harness/agent/default/nodes/Operations";
import { AiNode, AiNodeOutput, AiOutcome } from "@agent-harness/agent/engine/Node";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "@agent-harness/agent/operations/Executor";
import {
  AiClassifiedExtension,
  AiDecidedExtension,
  AiFactsExtractedExtension,
  AiTitledExtension,
  AiTurnSummarizedExtension,
} from "@agent-harness/agent/records/Messages";
import { AiMemoryRecalledExtension } from "@agent-harness/agent/records/Recall";
import { ScriptedGenerator, SlowModel, agentContext, answer, eventsOf, recordingStep, user } from "./EngineSupport";

const { Completed, Failed, Skipped } = OperationEventKind;

const failing = aiCallError({ kind: AiCallErrorKind.Transport, code: "down", message: "down", retryable: false });

type Extension = Parameters<typeof aiMessageExtensions>[1];

/** The records of one kind that a node output carries. */
function recordsOf<T = Record<string, unknown>>(out: AiNodeOutput, extension: Extension): T[] {
  return out.messages.flatMap((message: AiMessage) => aiMessageExtensions(message, extension) as T[]);
}

const ASKED = agentContext([user("u1", "Deploy the billing service. It is late.")]);
const SPENT = agentContext([user("u1", "Deploy the billing service.")], {
  budget: { maxOperationTokens: 5 },
  spend: { operations: { inputTokens: 10, outputTokens: 0 } },
});

type Row = {
  name: string;
  operation: OperationId;
  make: (required: boolean) => AiNode;
  reply: string;
  record: Extension;
  /** What the run's result holds. */
  result: Record<string, unknown>;
};

// one run of each aspect that reads the conversation and leaves a record
const ASPECTS: Row[] = [
  {
    name: "title",
    operation: OPERATIONS["title.generate"].id,
    make: (required) => new Title({ required }),
    reply: '{"title": "Billing deploy"}',
    record: AiTitledExtension,
    result: { text: "Billing deploy" },
  },
  {
    name: "turn summary",
    operation: OPERATIONS["summaries.turn"].id,
    make: (required) => new TurnSummary({ required }),
    reply: '{"summary": "The person asked for a billing deploy."}',
    record: AiTurnSummarizedExtension,
    result: { text: "The person asked for a billing deploy." },
  },
  {
    name: "fact extraction",
    operation: OPERATIONS["memory.extract"].id,
    make: (required) => new FactExtraction({ required }),
    reply: '{"facts": [{"kind": "decision", "text": "Deploy billing", "from_messages": ["u1"]}]}',
    record: AiFactsExtractedExtension,
    result: { items: [{ kind: "decision", text: "Deploy billing" }] },
  },
  {
    name: "classify",
    operation: OPERATIONS["decisions.classify"].id,
    make: (required) => new Classify(["billing", "other"], { required }),
    reply: '{"label": "billing", "reason": "it names the service"}',
    record: AiClassifiedExtension,
    result: { label: "billing" },
  },
  {
    name: "decide",
    operation: OPERATIONS["decisions.decide"].id,
    make: (required) => new Decide("Is it about a deploy?", { required }),
    reply: '{"answer": "yes", "reason": "it says deploy"}',
    record: AiDecidedExtension,
    result: { yes: true },
  },
];

describe("an aspect on runOperation", () => {
  for (const row of ASPECTS) {
    describe(row.name, () => {
      test("one run: the record, the value, one operation.completed and the ledger purpose", async () => {
        const model = new ScriptedGenerator(answer(row.reply));
        const { step, events } = recordingStep(model);
        const out = await row.make(false).run({ context: ASKED }, step);
        expect(out.outcome).toBe(AiOutcome.Success);
        expect(model.calls).toBe(1);
        expect(recordsOf(out, row.record)).toHaveLength(1);
        const [event] = eventsOf(events, Completed);
        expect(eventsOf(events, Completed)).toHaveLength(1);
        expect(event?.run).toMatchObject({ operation: row.operation, status: OperationRunStatus.Ok, result: row.result });
        // the usage ledger names the run by the operation's id
        expect(operationPurpose(event!.run.operation)).toBe(row.operation);
        expect(event?.attempts.map((attempt) => [attempt.endpoint, attempt.status])).toEqual([[ENDPOINT_KINDS.Chat, OperationAttemptStatus.Ok]]);
      });

      test("a spent allowance makes no call: skipped as budget_spent, success even when required", async () => {
        const model = new ScriptedGenerator(answer(row.reply));
        const { step, events } = recordingStep(model);
        expect((await row.make(true).run({ context: SPENT }, step)).outcome).toBe(AiOutcome.Success);
        expect(model.calls).toBe(0);
        expect(eventsOf(events, Skipped)[0]?.run).toMatchObject({ operation: row.operation, skipReason: OperationSkipReason.BudgetSpent });
      });

      test("a failed call is reported and does not end the turn, unless required", async () => {
        const { step, events } = recordingStep(new ScriptedGenerator(failing));
        expect((await row.make(false).run({ context: ASKED }, step)).outcome).toBe(AiOutcome.Success);
        expect((await row.make(true).run({ context: ASKED }, step)).outcome).toBe(AiOutcome.Failed);
        expect(eventsOf(events, Failed).map((event) => event.run.status)).toEqual([OperationRunStatus.Failed, OperationRunStatus.Failed]);
      });

      test("with nothing to read it is skipped as no_input, without a call", async () => {
        const model = new ScriptedGenerator(answer(row.reply));
        const { step, events } = recordingStep(model);
        const base = agentContext([user("u1", "Go.")]);
        const empty = { ...base, messages: [], turn: { ...base.turn, messages: [] } };
        expect((await row.make(true).run({ context: empty }, step)).outcome).toBe(AiOutcome.Success);
        expect(model.calls).toBe(0);
        expect(eventsOf(events, Skipped)[0]?.run.skipReason).toBe(OperationSkipReason.NoInput);
      });
    });
  }

  test("a cancel in flight ends the node canceled, with no operation.failed", async () => {
    const model = new SlowModel(200, answer('{"label": "billing", "reason": ""}'));
    const { step, events } = recordingStep(model);
    const running = new Classify(["billing", "other"]).run({ context: ASKED }, step);
    await model.started;
    step.cancellation.cancel("stop");
    expect((await running).outcome).toBe(AiOutcome.Canceled);
    expect(eventsOf(events, Failed)).toHaveLength(0);
  });

  test("a label outside the set is never a decision", async () => {
    const { step, events } = recordingStep(new ScriptedGenerator(answer('{"label": "other", "reason": "r"}')));
    const out = await new Classify(["billing"], { fallback: null }).run({ context: ASKED }, step);
    expect(recordsOf(out, AiClassifiedExtension)).toHaveLength(0);
    expect(eventsOf(events, Failed)).toHaveLength(1);
  });
});

describe("the history reaches the side call only", () => {
  /** A chat executor that records what it was asked and answers a title. */
  function spy(): IOperationExecutor<never, unknown> & { readonly calls: ExecutorCall<never>[] } {
    const calls: ExecutorCall<never>[] = [];
    return {
      calls,
      async run(call): Promise<ExecutorAnswer<unknown>> {
        calls.push(call);
        return { value: { text: "T", address: "test:m", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }, caller: null } };
      },
    };
  }

  test("the title run is given the earlier titles, bounded, and no other call is made", async () => {
    const chat = spy();
    const model = new ScriptedGenerator(answer("never called"));
    const { step } = recordingStep(model);
    const history = { recent: async () => [{ kind: "title", text: "Billing deploy" }] };
    await new Title({ history, executors: { [ENDPOINT_KINDS.Chat]: chat } }).run({ context: ASKED }, step);
    expect(chat.calls[0]?.history).toEqual([{ kind: "title", text: "Billing deploy" }]);
    expect(model.calls).toBe(0);
  });
});

describe("the title node", () => {
  test("a failed model title is the first sentence of what was said, at no cost", async () => {
    const { step } = recordingStep(new ScriptedGenerator(failing));
    const out = await new Title().run({ context: ASKED }, step);
    expect(recordsOf(out, AiTitledExtension)[0]).toMatchObject({ text: "Deploy the billing service", address: "first_sentence" });
  });

  test("once: a model's title stands and the node makes no call", async () => {
    const model = new ScriptedGenerator(answer('{"title": "Billing deploy"}'));
    const first = await new Title().run({ context: ASKED }, recordingStep(model).step);
    const context = { ...ASKED, messages: [...ASKED.messages, ...first.messages] };
    const again = await new Title({ once: true }).run({ context }, recordingStep(model).step);
    expect(again.messages).toHaveLength(0);
    expect(model.calls).toBe(1);
  });

  test("once: the first-sentence title is replaced by a model's", async () => {
    const model = new ScriptedGenerator(answer('{"title": "Billing deploy"}'));
    const first = await new FirstTitle().run({ context: ASKED }, recordingStep(model).step);
    const context = { ...ASKED, messages: [...ASKED.messages, ...first.messages] };
    const out = await new Title({ once: true }).run({ context }, recordingStep(model).step);
    expect(recordsOf(out, AiTitledExtension)[0]).toMatchObject({ text: "Billing deploy" });
  });
});

describe("the decide node", () => {
  test.each([
    ["yes", true],
    ["no", false],
  ])("reads the answer %s as %p", async (said, yes) => {
    const model = new ScriptedGenerator(answer(`{"answer": "${said}", "reason": "r"}`));
    const out = await new Decide("Is it a deploy?").run({ context: ASKED }, recordingStep(model).step);
    expect(recordsOf(out, AiDecidedExtension)[0]).toMatchObject({ yes });
  });
});

describe("the memory recall aspect", () => {
  const candidates = [
    { id: "f1", kind: "preference", statement: "Prefers Postgres." },
    { id: "f2", kind: "fact", statement: "Billing runs on Fly." },
  ];
  const withRecall = (budget?: object, spend?: object) =>
    agentContext([user("u1", "Where does billing run?")], { turn: { recall: { candidates } }, budget, spend });
  const ids = (out: AiNodeOutput) =>
    recordsOf<{ facts: { id: string }[] }>(out, AiMemoryRecalledExtension)[0]?.facts.map((f) => f.id);

  test("without a judge the candidates go on in the host's order, with no run", async () => {
    const model = new ScriptedGenerator(answer('{"ids": []}'));
    const { step, events } = recordingStep(model);
    const out = await new MemoryRecall({ judge: false }).run({ context: withRecall() }, step);
    expect(model.calls).toBe(0);
    expect(ids(out)).toEqual(["f1", "f2"]);
    expect(events.filter((event) => event.kind === Completed)).toHaveLength(0);
  });

  test("the judge chooses by id, and its run is the one event", async () => {
    const { step, events } = recordingStep(new ScriptedGenerator(answer('{"ids": ["f2"]}')));
    const out = await new MemoryRecall().run({ context: withRecall() }, step);
    expect(recordsOf(out, AiMemoryRecalledExtension)[0]).toMatchObject({ judged: true, dropped: ["f1"] });
    expect(ids(out)).toEqual(["f2"]);
    expect(eventsOf(events, Completed)[0]?.run.operation).toBe(OPERATIONS["memory.recall"].id);
  });

  test.each([
    ["the judge fails", () => new ScriptedGenerator(failing), () => withRecall(), Failed],
    [
      "the allowance is spent",
      () => new ScriptedGenerator(answer('{"ids": ["f1"]}')),
      () => withRecall({ maxOperationTokens: 5 }, { operations: { inputTokens: 10, outputTokens: 0 } }),
      Skipped,
    ],
  ])("when %s, nothing is chosen and the turn goes on", async (_name, model, context, kind) => {
    const { step, events } = recordingStep(model());
    const out = await new MemoryRecall().run({ context: context() }, step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(ids(out)).toEqual([]);
    expect(eventsOf(events, kind)).toHaveLength(1);
  });

  test("no candidates: no run and no record", async () => {
    const model = new ScriptedGenerator(answer('{"ids": []}'));
    const none = agentContext([user("u1", "Hi")], { turn: { recall: { candidates: [], error: "query failed" } } });
    const out = await new MemoryRecall().run({ context: none }, recordingStep(model).step);
    expect(out.messages).toHaveLength(0);
    expect(model.calls).toBe(0);
  });

  test("a cancel during the judge ends the node canceled", async () => {
    const model = new SlowModel(200, answer('{"ids": []}'));
    const { step } = recordingStep(model);
    const running = new MemoryRecall().run({ context: withRecall() }, step);
    await model.started;
    step.cancellation.cancel("stop");
    expect((await running).outcome).toBe(AiOutcome.Canceled);
  });
});

describe("Afterwards and Alongside", () => {
  const nodes = () => [new Title(), new FactExtraction({ required: true })];
  const script = () => new ScriptedGenerator(answer('{"title": "T"}'), answer('{"facts": []}'));
  const kindOf = (message: AiMessage) => (aiMessageExtensions(message, AiTitledExtension).length > 0 ? "title" : "facts");

  test("Afterwards keeps the nodes' records in the order the nodes were given", async () => {
    const out = await new Afterwards(nodes()).run({ context: ASKED }, recordingStep(script()).step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(out.messages.map(kindOf)).toEqual(["title", "facts"]);
  });

  test("Afterwards: a required node that fails fails the turn, and the others' records are kept", async () => {
    const model = new ScriptedGenerator(answer('{"title": "T"}'), failing);
    const out = await new Afterwards(nodes()).run({ context: ASKED }, recordingStep(model).step);
    expect(out.outcome).toBe(AiOutcome.Failed);
    expect(recordsOf(out, AiTitledExtension)).toHaveLength(1);
  });

  test("Alongside holds each node's run as a task, and starts none twice", async () => {
    const { step } = recordingStep(script());
    const node = new Alongside([new Title()]);
    expect((await node.run({ context: ASKED }, step)).messages).toHaveLength(0);
    expect(step.background.map((t) => t.name)).toEqual([`alongside:${OPERATIONS["title.generate"].id}`]);
    await node.run({ context: ASKED }, step);
    expect(step.background).toHaveLength(1);
    expect(recordsOf(await step.background[0]!.promise, AiTitledExtension)).toHaveLength(1);
  });
});

describe("the main chat request", () => {
  test("is byte for byte the same with the aspects around the loop as without them", async () => {
    const plain = new ScriptedGenerator(answer("the answer"));
    await new AiAgent("a", { model: "test:m", client: plain, graph: conversationGraph({ title: false, facts: false }) }).request("hi");
    // the title goes out first (alongside the loop), then the loop's own call, then the facts
    const around = new ScriptedGenerator(answer('{"title": "T"}'), answer("the answer"), answer('{"facts": []}'));
    await new AiAgent("a", { model: "test:m", client: around, graph: conversationGraph({ title: true, facts: true }) }).request("hi");
    expect(around.calls).toBe(3);
    // the message ids are drawn at random per run: everything else is the same bytes
    const bytes = (request: unknown): string => JSON.stringify(request).replace(/"id":"[^"]*"/g, '"id":"_"');
    expect(bytes(around.requests[1])).toBe(bytes(plain.requests[0]));
  });
});
