import { describe, expect, test } from "bun:test";

import { countingIds } from "@agent-harness/core/Ids";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { IAiCompactionHost, StoredTurnSummary, TurnSummaryToSave } from "@agent-harness/agent/default/compaction/Host";
import { Compact } from "@agent-harness/agent/default/nodes/Compact";
import { compactedForReplay } from "@agent-harness/agent/harness/cli/Replay";
import { conversationPrompt } from "@agent-harness/agent/harness/cli/Prompt";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiAgentContextSchema, aiAgentContextAppended } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { ownMessages } from "@agent-harness/agent/records/Messages";
import { OperationsSettingsSchema } from "@agent-harness/agent/records/Settings";
import { ScriptedGenerator, agentContext, answer, chatSaid, recordingStep, user } from "./EngineSupport";

const long = "word ".repeat(600);
const ids = countingIds("made");
const assistant = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const exchange = (n: number, text = long): AiMessage[] => [user(`u${n}`, `question ${n} ${text}`), assistant(`a${n}`, `reply ${n} ${text}`)];
const block = (summary: string) => answer(JSON.stringify({ summary, left_out: "", keep_messages: [] }));
const turnSummary = (summary: string) => answer(JSON.stringify({ summary }));

/** A harness model of 4,500 tokens: the trigger is 3,325. A large one: nothing is over. */
const SMALL = { contextTokens: 4_500, maxOutputTokens: 500 };
const LARGE = { contextTokens: 200_000 };

const operations = OperationsSettingsSchema.parse({
  compaction: { operations: { context: { options: { replay_history: true, long_turn_tokens: 800, block_max_tokens: 300, recent_tokens: 1_500 } } } },
});

/** A context whose last message is the request of the running turn. */
function contextOf(history: readonly AiMessage[], request: string): AiAgentContext {
  const base = agentContext([...history, user(request, "Go on.")], { turnLength: 1 });
  const settings = { ...base.settings, operations };
  return AiAgentContextSchema.parse({ ...base, settings, turn: { ...base.turn, settings } });
}

function session(turns: number) {
  const rows = new Map<string, StoredTurnSummary>();
  const saved: TurnSummaryToSave[] = [];
  const host: IAiCompactionHost = {
    turns: new Map(Array.from({ length: turns }, (_, i) => [[`u${i + 1}`, `t-${i + 1}`], [`a${i + 1}`, `t-${i + 1}`]] as const).flat()),
    turnSummaries: async (ids) => new Map(ids.flatMap((id) => (rows.has(id) ? [[id, rows.get(id)!] as const] : []))),
    memoriesOf: async () => [],
    extractsMemories: async () => false,
    saveTurnSummary: async (summary) => {
      saved.push(summary);
      rows.set(summary.turnId, { content: summary.content, throughMessageId: summary.throughMessageId });
    },
    saveBlock: async () => "sum-1",
  };
  return { host, saved };
}

/** What a harness does before it opens a new session: the signals it yields and the context it replays. */
async function replay(
  generator: ScriptedGenerator,
  context: AiAgentContext,
  host: IAiCompactionHost,
  limits: object,
  options: { readonly replayFromMessageId?: string | null; readonly force?: boolean } = {},
) {
  const { step } = recordingStep(generator, { extra: { compaction: host, ids } });
  const run = compactedForReplay(context, step, { limits, ...options });
  const signals: AiHarnessSignal[] = [];
  let next = await run.next();
  while (!next.done) {
    signals.push(next.value);
    next = await run.next();
  }
  return {
    signals,
    prompt: conversationPrompt(next.value, limits, {
      replayHistory: options.force === true || context.settings.operations?.compaction?.operations?.context?.options?.replay_history === true,
      replayFromMessageId: options.replayFromMessageId ?? null,
    }),
    context: next.value,
  };
}

const HISTORY = [...exchange(1), ...exchange(2), ...exchange(3, "short"), ...exchange(4), ...exchange(5, "newest")];
const said = (generator: ScriptedGenerator, at: number): string => chatSaid(generator.requests[at]!).map((one) => one.text).join("\n");

describe("history replayed to an external harness", () => {
  test("default: no replay, model call or compaction signal", async () => {
    const base = contextOf(HISTORY, "now");
    const context = { ...base, settings: { ...base.settings, operations: {} } };
    const generator = new ScriptedGenerator(answer("unused"));
    const made = await replay(generator, context, session(5).host, SMALL);
    expect(generator.calls).toBe(0);
    expect(made.signals).toEqual([]);
    expect(made.context).toBe(context);
    expect(made.prompt).toBe("Go on.");
  });

  test("forced handoff compacts only the turns after the target harness coverage marker", async () => {
    const base = contextOf([...exchange(1), ...exchange(2), ...exchange(3), ...exchange(4), ...exchange(5)], "now");
    const settings = { ...base.settings, operations: {} };
    const context = AiAgentContextSchema.parse({ ...base, settings, turn: { ...base.turn, settings } });
    const blockAnswer = block("DELTA BLOCK");
    const generator = new ScriptedGenerator(...Array.from({ length: 8 }, () => blockAnswer));
    const made = await replay(generator, context, session(5).host, SMALL, { replayFromMessageId: "a2", force: true });

    expect(generator.calls).toBeGreaterThan(0);
    expect(made.signals.map((signal) => signal.signal)).toContain("history_compacted");
    expect(made.prompt).not.toContain("question 1");
    expect(made.prompt).not.toContain("question 2");
    expect(made.prompt).toContain("DELTA BLOCK");
    expect(made.prompt.endsWith("Go on.")).toBe(true);
  });

  test("it fits: the whole history, no model call", async () => {
    const generator = new ScriptedGenerator(answer("unused"));
    const made = await replay(generator, contextOf(HISTORY, "now"), session(5).host, LARGE);

    expect(generator.calls).toBe(0);
    expect(made.signals).toEqual([]);
    expect(made.prompt).toContain("question 1");
  });

  test("too large: it is compacted, not dropped, and the newest content stays", async () => {
    const generator = new ScriptedGenerator(turnSummary("turn one"), turnSummary("turn two"), block("THE BLOCK"));
    const { host, saved } = session(5);
    const made = await replay(generator, contextOf(HISTORY, "now"), host, SMALL);

    // Only the long turns that left the newest content are summarised, oldest first.
    expect(saved.map((one) => one.turnId)).toEqual(["t-1", "t-2"]);
    expect(generator.calls).toBe(3);
    expect(made.prompt).toContain("question 3 short");
    expect(made.signals.map((one) => one.signal)).toEqual(["history_compacted"]);
    expect(made.prompt).toContain("THE BLOCK");
    expect(made.prompt).toContain("reply 5 newest");
    expect(made.prompt).not.toContain("question 1");
    expect(made.prompt).not.toContain("too long to repeat");
    expect(made.prompt.endsWith("Go on.")).toBe(true);
  });

  test("the compact block the turn made is not a message of the turn: nothing extracts from it", async () => {
    const generator = new ScriptedGenerator(turnSummary("one"), turnSummary("two"), block("THE BLOCK"));
    const made = await replay(generator, contextOf(HISTORY, "now"), session(5).host, SMALL);

    const turn = made.context.turn.messages.filter((message) => message.role.sent);
    expect(turn.map((message) => aiMessageText(message)).join()).toContain("THE BLOCK");
    expect(ownMessages(made.context.messages, turn).map((message) => message.id)).toEqual(["now"]);
  });

  test("external to ours: the loop reads the block and calls no model", async () => {
    const first = new ScriptedGenerator(turnSummary("one"), turnSummary("two"), block("THE BLOCK"));
    const { host } = session(5);
    const { context } = await replay(first, contextOf(HISTORY, "now"), host, SMALL);

    const ours = new ScriptedGenerator(answer("unused"));
    ours.capabilities = async () => textInTextOut({ contextTokens: 200_000, outputTokens: 1_000 });
    await new Compact().run({ context }, recordingStep(ours, { extra: { compaction: host } }).step);

    expect(ours.calls).toBe(0);
  });

  test("a short older turn goes to compaction as its first and last message, with no turn summary", async () => {
    const generator = new ScriptedGenerator(block("THE BLOCK"));
    const { host, saved } = session(5);
    const history = [...exchange(1, "short start"), ...exchange(2), ...exchange(3), ...exchange(4)];
    await replay(generator, contextOf(history, "now"), host, SMALL);

    expect(said(generator, generator.calls - 1)).toContain("question 1 short start");
    expect(saved.map((one) => one.turnId)).not.toContain("t-1");
  });

  test("many switches: a turn is summarised once", async () => {
    // The block's answer also reads as a turn summary, so every call gets it.
    const generator = new ScriptedGenerator(block("FIRST BLOCK"));
    const { host, saved } = session(8);
    let { context } = await replay(generator, contextOf(HISTORY, "now"), host, SMALL);
    await replay(new ScriptedGenerator(answer("unused")), context, host, LARGE);

    // Three more turns, then another harness with a new session.
    const later = [assistant("a-now", "done"), ...exchange(6), ...exchange(7), ...exchange(8, "newest")];
    context = later.reduce(aiAgentContextAppended, context);
    context = AiAgentContextSchema.parse({ ...context, turn: { ...context.turn, messages: [user("then", "Go on.")] }, messages: [...context.messages, user("then", "Go on.")] });
    const before = saved.length;
    const second = await replay(new ScriptedGenerator(block("SECOND BLOCK")), context, host, SMALL);

    const summarised = saved.map((one) => one.turnId);
    expect(before).toBeGreaterThan(0);
    expect(summarised.length).toBeGreaterThan(before);
    expect(new Set(summarised).size).toBe(summarised.length);
    expect(second.prompt).toContain("SECOND BLOCK");
    expect(second.prompt).not.toContain("question 1");
  });
});
