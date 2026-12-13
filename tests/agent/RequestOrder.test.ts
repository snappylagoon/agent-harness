import { describe, expect, test } from "bun:test";

import { z } from "zod";
import { aiGraphStep } from "@agent-harness/agent/engine/Step";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import { aiAgentContextToContext } from "@agent-harness/agent/records/Context";
import { AiAgentDefaultsSchema, AiAgentRequestSchema } from "@agent-harness/agent/Request";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { aiMessageWithTurnNote, aiTurnNotePart } from "@agent-harness/agent/TurnNote";
import type { AiTurnNote } from "@agent-harness/agent/TurnNote";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { isAiRefused, start } from "@agent-harness/agent/Turn";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/index";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AT, SETTINGS } from "./support";

// A request starts with its tools and system text, so their order must not depend on when something was registered:
// the same set in any order is the same bytes. And the turn note tells a changing fact once, in the stored message.

const NAMES = ["zeta", "Alpha", "beta", "mcp_b", "mcp_a"];
const ORDERS: ReadonlyArray<readonly string[]> = [NAMES, [...NAMES].reverse(), ["beta", "mcp_a", "zeta", "Alpha", "mcp_b"]];

async function firstContext(options: {
  readonly tools: readonly string[];
  readonly skills: readonly string[];
  readonly note?: AiTurnNote;
  readonly instructions?: string;
  readonly model?: string;
  readonly history?: readonly AiMessage[];
}) {
  const runtime = new LocalRuntime();
  for (const name of options.tools) {
    runtime.tool({ name, description: `the ${name} tool`, input: z.object({ text: z.string() }), run: () => "ok" });
  }
  const clock = new ManualClock(AT);
  const step = aiGraphStep({
    agent: { id: "a1", name: "a1" },
    generator: { textSettings: async (address: string) => AiResolvedTextSettingsSchema.parse({ ...SETTINGS, modelId: address }) } as never,
    clock,
    ids: countingIds("id"),
    emit: new AiEmitter({ agentId: "a1", turnId: "t1", clock, sinks: [] }),
    tools: runtime,
    approver: async () => true,
  });
  const skills = options.skills.map((name) =>
    AiSkillSchema.parse({ name, description: `about ${name}`, template: `Text of ${name}.`, directory: "", loading: name.length % 2 === 0 ? "on_demand" : "inline" }),
  );
  const started = await start({
    defaults: AiAgentDefaultsSchema.parse({ model: options.model ?? "p:m", instructions: options.instructions ?? "be brief", skills, ...(options.note === undefined ? {} : { note: options.note }) }),
    request: AiAgentRequestSchema.parse({
      turnId: "t1",
      input: "hello",
      ...(options.history === undefined ? {} : { context: { messages: options.history, settings: { kind: "text", modelId: options.model ?? "p:m", maxOutputTokens: 100 } } }),
    }),
    at: AT,
    step,
  });
  if (isAiRefused(started)) {
    throw new Error(started.error.message);
  }
  return started;
}

describe("the same tools and skills registered in another order are the same request", () => {
  test.each(ORDERS.map((order, index) => [index, order] as const))("order %#", async (_index, order) => {
    const reference = await firstContext({ tools: NAMES, skills: NAMES });
    const other = await firstContext({ tools: order, skills: order });
    expect(JSON.stringify(aiAgentContextToContext(other))).toBe(JSON.stringify(aiAgentContextToContext(reference)));
  });

  test("tools are in code-unit order (capitals first), the client tool last", async () => {
    const started = await firstContext({ tools: NAMES, skills: [] });
    expect(started.tools.map((tool) => tool.name)).toEqual(["Alpha", "beta", "mcp_a", "mcp_b", "zeta", "ask_user_question"]);
  });
});

describe("a turn note is told when it is new or changed, never repeated", () => {
  const note = (text: string, idle = false): AiTurnNote => ({ name: "workspace_folders", text, idle });
  const told = (text: string) => [aiMessageWithTurnNote(aiMessageFromText(AiRole.USER, "earlier question", { id: "u0" }), [], note(text))];
  const textOf = (message: { readonly content: readonly { readonly kind: string; readonly text?: string }[] }) => message.content.map((part) => part.text ?? "");
  const question = aiMessageFromText(AiRole.USER, "next", { id: "u1" });

  test.each([
    ["first turn", [], note("A"), true],
    ["first turn, idle", [], note("none", true), false],
    ["unchanged since the history said it", told("A"), note("A"), false],
    ["changed", told("A"), note("B"), true],
    ["idle value that replaces an earlier note", told("A"), note("none", true), true],
  ] as const)("%s", (_label, history, given, expectsNote) => {
    const message = aiMessageWithTurnNote(question, history, given);
    expect(textOf(message)).toEqual(expectsNote ? [aiTurnNotePart(given), "next"] : ["next"]);
  });
});

describe("a turn note is not what the person wrote", () => {
  const noted = (text: string) => aiMessageWithTurnNote(aiMessageFromText(AiRole.USER, text, { id: "u1" }), [], { name: "workspace_folders", text: "folders", idle: false });

  test("the text of the message, as a title, a search or an export reads it, leaves the note out", () => {
    expect(aiMessageText(noted("hello"))).toBe("hello");
  });

  test("a message that is only a note-shaped text is the person's own", () => {
    const own = aiMessageFromText(AiRole.USER, '<note name="x">\nhi\n</note>', { id: "u2" });
    expect(aiMessageText(own)).toBe('<note name="x">\nhi\n</note>');
  });
});

// What may change the prefix (the start of a request: model, system text, tools, then the history). A row that must change it is a deliberate
// act of the person or a rollup; a row that must not is something another session, a reconnect or a registration order does. A new thing put in
// the system text or the tools has to be placed in one of these two lists.
describe("what may change the prefix", () => {
  const history = [aiMessageFromText(AiRole.USER, "earlier question", { id: "h1" }), aiMessageFromText(AiRole.ASSISTANT, "earlier answer", { id: "h2" })];
  const base = { tools: NAMES, skills: NAMES, history };
  const prefix = async (options: Partial<Parameters<typeof firstContext>[0]>) => {
    const sent = aiAgentContextToContext(await firstContext({ ...base, ...options })) as { system: unknown; tools: unknown; settings: { modelId: string }; messages: readonly unknown[] };
    // the last message is the turn's own (the new question, with a note when there is one): the prefix is what comes before it
    return JSON.stringify({ model: sent.settings.modelId, system: sent.system, tools: sent.tools, history: sent.messages.slice(0, history.length) });
  };

  test.each([
    ["the system prompt file is edited", { instructions: "be brief, and polite" }],
    ["a tool is added (an MCP server connects)", { tools: [...NAMES, "mcp_c"] }],
    ["a skill is added", { skills: [...NAMES, "gamma"] }],
    ["the model changes", { model: "p:other" }],
    ["a rollup or a window step changes the front of the history (the window is in HistoryHydrate.test.ts)", { history: [aiMessageFromText(AiRole.USER, "a summary of the earlier turns", { id: "h1" }), history[1] as AiMessage] }],
  ] as const)("changes it: %s", async (_what, change) => {
    expect(await prefix(change)).not.toBe(await prefix({}));
  });

  test.each([
    ["tools and skills registered in another order", { tools: [...NAMES].reverse(), skills: [...NAMES].reverse() }],
    ["a reconnect that builds the same request again", {}],
    ["another session gave a folder (told in the new message only)", { note: { name: "workspace_folders", text: "a new folder", idle: false } }],
  ] as const)("does not change it: %s", async (_what, change) => {
    expect(await prefix(change)).toBe(await prefix({}));
  });
});
