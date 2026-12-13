import { expect } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { Summarize } from "@agent-harness/agent/default/nodes/Operations";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { AiSummarizedExtension, summariesOf } from "@agent-harness/agent/records/Messages";
import type { AiSummarized } from "@agent-harness/agent/records/Messages";
import type { IPromptSource } from "@agent-harness/agent/prompts/Source";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { countingIds } from "@agent-harness/core/Ids";
import { AiRole, aiMessageExtensions, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import type { Session } from "@agent-harness/sessions/records/Session";
import { newJournalPolicy } from "@agent-harness/sessions/Journal";
import type { SessionJournal } from "@agent-harness/sessions/Journal";
import { runAfterTurn } from "@agent-harness/sessions/services/SessionSideCalls";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationEventKind, operationEventKindOf } from "@agent-harness/core/operations/Run";
import type { OperationRun } from "@agent-harness/core/operations/Run";

import { FakeRuntime, runDefault } from "../../../../agent/DefaultSupport";
import { ScriptedGenerator, agentContext, answer, chatSystemText, chatTexts, recordingStep, toolCall, user } from "../../../../agent/EngineSupport";
import { StepRegistry } from "../../../Gherkin";

/** What a request says, as text: its system message, then the conversation. */
function textOf(request: ChatRequest): string {
  return [chatSystemText(request), ...chatTexts(request)].join("\n");
}

/** One compaction run, kept so it can be replayed: the conversation it read and the answer the model gave. */
type Compaction = { readonly before: readonly AiMessage[]; readonly reply: string; readonly number: number };

/**
 * One scenario of the side calls: compaction nodes run over a scripted model (kept messages carried from one compaction to the
 * next), and the operations the session side runs outside the agent's nodes (after a turn with no graph, the permission check).
 */
export class SideWorld {
  /** The conversation as a transcript: what the person said, what was answered, and what each compaction appended. */
  list: AiMessage[] = [];

  /** What was said, by message id: the words a kept message must be copied with. */
  readonly said = new Map<string, string>();

  /** The model's answers to the compactions, in order. */
  readonly replies: string[] = [];

  readonly compactions: Compaction[] = [];

  events: AiAgentEvent[] = [];

  /** The requests the last scripted model was sent, as text. */
  requests: string[] = [];

  readonly source = new Map<string, string>();

  /** The operation settings a session type gives the agent (a prompt, say), by operation. */
  operations: Record<string, unknown> = {};

  reply = "";

  recorded: AiMessage[] = [];

  /** The runs the journal was asked to keep. */
  runs: OperationRun[] = [];

  get prompts(): IPromptSource | null {
    return this.source.size === 0 ? null : { get: (id: string) => this.source.get(id) ?? null };
  }

  get records(): AiSummarized[] {
    return [...summariesOf(this.list).values()];
  }

  get lastRecord(): AiSummarized {
    const found = this.records.at(-1);
    if (found === undefined) {
      throw new Error("no compaction has run: add 'When the compaction runs'");
    }
    return found;
  }

  get lastSummary(): AiMessage {
    const id = this.lastRecord.summaryMessageId;
    const found = this.list.find((message) => message.id === id);
    if (found === undefined) {
      throw new Error(`no summary message ${id}`);
    }
    return found;
  }

  get lastRequest(): string {
    const found = this.requests.at(-1);
    if (found === undefined) {
      throw new Error("the model was not called");
    }
    return found;
  }

  async compact(before: readonly AiMessage[], reply: string, number: number): Promise<{ events: AiAgentEvent[]; messages: readonly AiMessage[]; requests: string[] }> {
    const generator = new ScriptedGenerator(answer(reply));
    const { step, events } = recordingStep(generator, {
      extra: { ids: countingIds(`c${number}`), ...(this.prompts === null ? {} : { prompts: this.prompts }) },
    });
    const node = new Summarize({ over: 10, keepRecentTurns: 1 });
    const out = await node.run({ context: agentContext(before, { turnLength: 1 }) }, step);
    return { events, messages: out.messages, requests: generator.requests.map((request) => textOf(request)) };
  }

  /** The agent's context with the session type's operation settings and the turn's two messages. */
  contextOfTurn(): AiAgentContext {
    const messages = [user("u1", "Please rename the module."), aiMessageFromText(AiRole.ASSISTANT, "Renamed it.", { id: "a1" })];
    const base = agentContext(messages, { turnLength: 2 });
    const settings = { ...base.settings, operations: this.operations };
    return AiAgentContextSchema.parse({ ...base, settings, turn: { ...base.turn, settings } });
  }
}

export const steps = new StepRegistry<SideWorld>();

// ── the conversation ──

steps.step("the person says {string}: {string}", (world: SideWorld, id: string, text: string) => {
  world.list.push(user(id, text));
  world.said.set(id, text);
});

steps.step("the person says {string} in {int} words", (world: SideWorld, id: string, words: number) => {
  const text = `Rule ${id}: ${"word ".repeat(words).trim()}`;
  world.list.push(user(id, text));
  world.said.set(id, text);
});

steps.step("the assistant answers {string}: {string}", (world: SideWorld, id: string, text: string) => {
  world.list.push(aiMessageFromText(AiRole.ASSISTANT, text, { id }));
});

// ── the compactions ──

steps.step("the summarising model keeps the messages {string}", (world: SideWorld, ids: string) => {
  const keep = ids.split(",").map((id) => id.trim()).filter((id) => id !== "");
  world.replies.push(JSON.stringify({ summary: `checkpoint ${world.replies.length + 1}`, left_out: "", keep_messages: keep }));
});

steps.step("the summarising model writes a summary of {int} words", (world: SideWorld, words: number) => {
  world.replies.push(JSON.stringify({ summary: "word ".repeat(words).trim(), left_out: "", keep_messages: [] }));
});

steps.step("the compaction runs", async (world: SideWorld) => {
  const number = world.compactions.length + 1;
  const reply = world.replies[number - 1];
  if (reply === undefined) {
    throw new Error(`no scripted answer for compaction ${number}: add 'the summarising model keeps the messages ...'`);
  }
  const before = [...world.list];
  const done = await world.compact(before, reply, number);
  expect(done.messages, "the node made no summary").toHaveLength(2);
  world.list.push(...done.messages);
  world.events = done.events;
  world.requests = done.requests;
  world.compactions.push({ before, reply, number });
});

steps.step("the prompt source has {string} as {string}", (world: SideWorld, id: string, text: string) => {
  world.source.set(id, text);
});

// ── what a compaction says ──

steps.step("the last summary keeps the messages {string}", (world: SideWorld, ids: string) => {
  expect(world.lastRecord.keptMessages.join(", ")).toBe(ids);
});

steps.step("the last summary skipped the messages {string}", (world: SideWorld, ids: string) => {
  expect(world.lastRecord.skippedMessages.join(", ")).toBe(ids);
});

steps.step("the last summary message keeps {string} word for word", (world: SideWorld, id: string) => {
  const text = world.said.get(id);
  expect(text, `nobody said ${id}`).toBeDefined();
  expect(aiMessageText(world.lastSummary)).toContain(`<said id="${id}">\n${text}\n</said>`);
});

steps.step("the last summary message does not keep {string}", (world: SideWorld, id: string) => {
  expect(aiMessageText(world.lastSummary)).not.toContain(`<said id="${id}">`);
});

steps.step("the record of the last summary holds the text of {string} word for word", (world: SideWorld, id: string) => {
  expect(world.lastRecord.kept.find((one) => one.id === id)?.text).toBe(world.said.get(id));
});

steps.step("the kept messages of the last summary take at most {int} tokens together", (world: SideWorld, most: number) => {
  const tokens = world.lastRecord.kept.reduce((sum, one) => sum + roughTextTokens(one.text), 0);
  expect(tokens, `kept: ${world.lastRecord.keptMessages.join(", ")}`).toBeLessThanOrEqual(most);
});

steps.step("the last request to the model contains {string}", (world: SideWorld, text: string) => {
  expect(world.lastRequest).toContain(text);
});

steps.step("the last request to the model does not contain {string}", (world: SideWorld, text: string) => {
  expect(world.lastRequest).not.toContain(text);
});

steps.step("the last request to the model offers {string} once", (world: SideWorld, id: string) => {
  const found = world.lastRequest.split(`[${id}] user:`).length - 1;
  expect(found).toBe(1);
});

steps.step("the last compaction run again from the same conversation writes the same summary and record", async (world: SideWorld) => {
  const last = world.compactions.at(-1)!;
  const again = await world.compact(last.before, last.reply, last.number);
  const [summary, step] = again.messages;
  const [record] = aiMessageExtensions(step!, AiSummarizedExtension);
  expect(aiMessageText(summary!)).toBe(aiMessageText(world.lastSummary));
  expect(JSON.stringify(record!.kept)).toBe(JSON.stringify(world.lastRecord.kept));
});

steps.step("a summary record written before carry-over reads with no kept texts", () => {
  const record = AiSummarizedExtension.schema.parse({
    node: OPERATIONS["summaries.session"].id,
    summaryMessageId: "s1",
    covers: ["m1"],
    keptMessages: ["m1"],
    address: "test:m",
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  expect(record.kept).toEqual([]);
});

// ── the run of the summary ──

/** The result of the `summaries.session` run in the one `operation.completed` event of the compaction. */
function compactionResult(world: SideWorld): { overBudget: boolean; tokens: number; targetTokens: number } {
  const event = world.events.find(
    (one) => one.kind === OperationEventKind.Completed && (one as unknown as { run: OperationRun }).run.operation === OPERATIONS["summaries.session"].id,
  ) as unknown as { run: OperationRun } | undefined;
  expect(event, "no completed run of the session summary").toBeDefined();
  return event!.run.result as { overBudget: boolean; tokens: number; targetTokens: number };
}

steps.step("the compaction run says the summary is over its budget", (world: SideWorld) => {
  expect(compactionResult(world)).toMatchObject({ overBudget: true });
});

steps.step("the compaction run says the summary is within its budget", (world: SideWorld) => {
  expect(compactionResult(world)).toMatchObject({ overBudget: false });
});

steps.step("the compaction run reports the summary's size and the target it was given", (world: SideWorld) => {
  const result = compactionResult(world);
  expect(result.tokens).toBeGreaterThan(result.targetTokens);
  expect(result.targetTokens).toBeGreaterThan(0);
});

// ── the operations outside the nodes ──

steps.step("the session type sets the {string} prompt to {string}", (world: SideWorld, operation: string, text: string) => {
  const [aspect, name] = operation.split(".") as [string, string];
  world.operations = { ...world.operations, [aspect]: { operations: { [name]: { prompt: text } } } };
});

steps.step("the journal kept a run of {string} that ended {string}", (world: SideWorld, operation: string, status: string) => {
  const found = world.runs.filter((run) => run.operation === operation);
  expect(found.map((run) => run.status)).toEqual([status as OperationRun["status"]]);
  expect(operationEventKindOf(found[0]!.status)).toBe(OperationEventKind.Completed);
});

/** The aspect each afterwards run belongs to: switched on for the run (the table's defaults leave them off). */
const OPERATION_OF = { title: ["title", "generate"], memory: ["memory", "extract"], turnSummary: ["summaries", "turn"] } as const;

async function afterTurn(world: SideWorld, flag: "title" | "memory" | "turnSummary", reply: string): Promise<void> {
  const [aspect, name] = OPERATION_OF[flag];
  const held = (world.operations[aspect] ?? {}) as { operations?: Record<string, object> };
  world.operations = { ...world.operations, [aspect]: { ...held, enabled: true, operations: { ...held.operations, [name]: { ...held.operations?.[name], enabled: true } } } };
  const generator = new ScriptedGenerator(answer(reply));
  const agent = new AiAgent("agent", { model: "test:m", client: generator });
  const journal = {
    record: async (message: AiMessage) => void world.recorded.push(message),
    recordRun: async (run: OperationRun) => void world.runs.push(run),
  } as unknown as SessionJournal;
  const env = {
    client: null,
    screen: null,
    prompts: world.prompts,
    uow: { operationRuns: { recent: async () => [] } },
    clock: { now: () => new Date(0) },
  } as unknown as SessionEnv;
  const session = { id: "ses_1", tenant: "t", title: null } as unknown as Session;
  await runAfterTurn(env, agent, world.contextOfTurn(), session, newJournalPolicy({ [flag]: true, timelineId: "tl_1" }), journal, "turn_1");
  world.requests = generator.requests.map((request) => textOf(request));
}

steps.step("the title is made after a turn that ran no graph, the model answering {string}", (world: SideWorld, reply: string) => afterTurn(world, "title", reply));

steps.step("the facts are made after a turn that ran no graph, the model answering {string}", (world: SideWorld, reply: string) => afterTurn(world, "memory", reply));

steps.step("the turn summary is made after a turn that ran no graph, the model answering {string}", (world: SideWorld, reply: string) =>
  afterTurn(world, "turnSummary", reply),
);

steps.step("the permission check judges a write in auto mode, the model answering {string}", async (world: SideWorld, reply: string) => {
  const generator = new ScriptedGenerator(toolCall("save"), answer(reply), answer("Saved."));
  const runtime = new FakeRuntime(() => aiToolCompleted("saved"));
  const caller = { id: "ana", name: null, kind: "user" as const };
  await runDefault(
    runtime,
    generator,
    { permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }), caller, ...(world.prompts === null ? {} : { prompts: world.prompts }) },
    true,
  );
  world.requests = generator.requests.map((request) => textOf(request));
});

steps.step("the request to the model number {int} contains {string}", (world: SideWorld, number: number, text: string) => {
  expect(world.requests[number - 1] ?? "").toContain(text);
});

steps.step("the request to the model number {int} does not contain {string}", (world: SideWorld, number: number, text: string) => {
  expect(world.requests[number - 1] ?? "").not.toContain(text);
});
