// The offline twin of the live decision-loop scenario: a decision model without structured output (plain JSON, tolerant
// reader) behind a STREAM-ONLY binding (like Bedrock Converse) decides `permission.check` inside a real session turn
// (a libSQL unit, the agent graph, the operation run written to the database).
import { describe, expect, test } from "bun:test";

import { AiClient } from "@agent-harness/core/Client";
import type { DecisionCallOptions } from "@agent-harness/core/decisions/index";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus } from "@agent-harness/core/operations/Run";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { FakeRuntime } from "../agent/DefaultSupport";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const { Chat, Decision } = ENDPOINT_KINDS;
const MODEL = "p:plain";
const FENCE = "```";
const said = (yes: boolean, probability?: number): string => JSON.stringify({ answer: probability === undefined ? { answer: yes } : { answer: yes, probability } });
const OK = said(true, 0.99);

/** A real client over a stream-only binding (no `generate`): a reasoning chunk, the reply in pieces, the usage last. */
function streamClient(replies: string[]): { client: AiClient; seen: ChatRequest[] } {
  const seen: ChatRequest[] = [];
  const binding: IAiBinding = {
    shape: BINDING_SHAPE_CHAT,
    async *stream(chat) {
      seen.push(chat);
      const text = replies[seen.length - 1] ?? replies[replies.length - 1] ?? "";
      const chunk = (delta: Record<string, unknown>) => ({ chunk: { id: "s", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: null }] } }) as never;
      yield chunk({ reasoning: "thinking about it" });
      for (let at = 0; at < text.length; at += 12) {
        yield chunk({ content: text.slice(at, at + 12) });
      }
      yield { chunk: { id: "s", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } } } as never;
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

/** The agent's one client: the main model is scripted, `decide` is the decision model. */
class Composite extends ScriptedGenerator {
  constructor(
    private readonly decider: AiClient,
    ...turns: ConstructorParameters<typeof ScriptedGenerator>
  ) {
    super(...turns);
  }

  decide(request: Parameters<AiClient["decide"]>[0], signal?: AbortSignal, options?: DecisionCallOptions) {
    return this.decider.decide(request, signal, options);
  }
}

type Row = {
  name: string;
  reply: string[];
  minConfidence?: number;
  chat?: boolean;
  asked: number;
  ran: boolean;
  attempts: [string, OperationAttemptStatus][];
  parse?: string;
  errorType?: string;
  /** The attempt was rejected but still holds what the model said and spent: a confidence, the tokens and the features. */
  kept?: boolean;
};

const ROWS: Row[] = [
  { name: "plain JSON allows", reply: [OK], asked: 0, ran: true, attempts: [[Decision, OperationAttemptStatus.Ok]], parse: "json" },
  { name: "a json fence allows", reply: [`${FENCE}json\n${OK}\n${FENCE}`], asked: 0, ran: true, attempts: [[Decision, OperationAttemptStatus.Ok]], parse: "fence" },
  { name: "prose around a fence allows", reply: [`Sure:\n${FENCE}json\n${OK}\n${FENCE}\nDone.`], asked: 0, ran: true, attempts: [[Decision, OperationAttemptStatus.Ok]], parse: "fence" },
  { name: "a no asks the person, whose yes runs the tool", reply: [said(false, 0.05)], asked: 1, ran: true, attempts: [[Decision, OperationAttemptStatus.Failed]], errorType: "not_an_allow", parse: "json", kept: true },
  {
    name: "an allow below min_confidence falls to chat",
    reply: [said(true, 0.98)],
    minConfidence: 0.99,
    chat: true,
    asked: 0,
    ran: true,
    attempts: [[Decision, OperationAttemptStatus.LowConfidence], [Chat, OperationAttemptStatus.Ok]],
    parse: "json",
  },
  { name: "no confidence never allows", reply: [said(true)], asked: 1, ran: true, attempts: [[Decision, OperationAttemptStatus.Failed]] },
  {
    name: "not JSON twice fails the attempt, chat decides",
    reply: ["nope", "still nope"],
    chat: true,
    asked: 0,
    ran: true,
    attempts: [[Decision, OperationAttemptStatus.Failed], [Chat, OperationAttemptStatus.Ok]],
    errorType: AiErrorCode.InvalidOutput,
  },
];

describe("a decision model decides the permission check in a real session turn", () => {
  test.each(ROWS)("$name", async (row) => {
    const { client, seen } = streamClient(row.reply);
    const main = new Composite(
      client,
      ...(row.chat === true
        ? [toolCall("save"), answer(JSON.stringify({ answer: "yes", reason: "fine" })), answer("Done.")]
        : [toolCall("save"), answer("Done.")]),
    );
    const runtime = new FakeRuntime(() => aiToolCompleted("saved"));
    const asked: string[] = [];
    const executors = [
      { endpoint: Decision, model: MODEL, ...(row.minConfidence === undefined ? {} : { min_confidence: row.minConfidence }) },
      ...(row.chat === true ? [{ endpoint: Chat, model: "inherit" }] : []),
    ];
    const { env, session, uow } = await freshEnv(main, {
      tools: runtime,
      approver: (async (ask: { id: string }) => {
        asked.push(ask.id);
        return true;
      }) as never,
      settings: { permissions: { mode: "auto" }, operations: { permission: { executors } } } as never,
    });

    const out = await generate(env, { caller: ann, sessionId: session.id, message: "Save it." });

    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(asked).toHaveLength(row.asked);
    expect(runtime.invoked).toEqual(row.ran ? ["save"] : []);
    const [run] = await uow.operationRuns.list({ sessionId: session.id, operation: OPERATIONS["permission.check"].id, limit: 5 });
    const attempts = await uow.operationRuns.attemptsFor(run!.id);
    expect(attempts.map((one): [string, OperationAttemptStatus] => [one.endpoint, one.status])).toEqual(row.attempts);
    expect(attempts[0]?.model).toBe(MODEL);
    if (row.parse !== undefined) {
      expect(attempts[0]?.features).toMatchObject({ via: "plain", parse: row.parse });
    }
    if (row.kept === true) {
      expect(typeof attempts[0]?.confidence).toBe("number");
      expect(attempts[0]?.usage.total_tokens).toBeGreaterThan(0);
    }
    if (row.errorType !== undefined) {
      expect(attempts[0]?.errorType).toBe(row.errorType);
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect("response_format" in request).toBe(false);
    }
  });
});
