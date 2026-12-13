import { describe, expect, test } from "bun:test";

import type { ChatResult } from "@agent-harness/core/converters/Converter";
import {
  choiceQuestion,
  decideWithChat,
  decisionsRequest,
  noulQuestion,
  readAnswer,
  scoreQuestion,
} from "@agent-harness/core/decisions/index";
import type { DecisionQuestion } from "@agent-harness/core/decisions/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/Result";

const questions: Record<string, DecisionQuestion> = {
  done: noulQuestion("is it done?"),
  team: choiceQuestion("which team?", ["a", "b"]),
  urgency: scoreQuestion("how urgent?", 1, 3),
};
const request = decisionsRequest({ model: "text-model", state: { ticket: "broken" }, questions });

function chatResult(content: string | null, refusal?: string): ChatResult {
  return {
    id: "c",
    object: "chat.completion",
    created: 0,
    model: "text-model",
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content, ...(refusal === undefined ? {} : { refusal }) } }],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  } as ChatResult;
}

async function ask(content: string | null, refusal?: string) {
  const seen: unknown[] = [];
  const result = await decideWithChat(async (chat) => {
    seen.push(chat);
    return chatResult(content, refusal);
  }, request);
  return { result, seen };
}

function reading(id: string, result: Awaited<ReturnType<typeof ask>>["result"]) {
  if (isAiCallError(result)) {
    throw new Error(result.message);
  }
  return readAnswer(questions[id] as DecisionQuestion, result.answers[id]);
}

const full = {
  done: { answer: true, probability: 0.9 },
  team: { label: "b", probabilities: { a: 0.2, b: 0.8 } },
  urgency: { value: 2, confidence: 0.6 },
};

describe("decideWithChat", () => {
  test("one structured chat call carries the state and every question, with a schema of the answer shape", async () => {
    const { seen } = await ask(JSON.stringify(full));
    expect(seen).toHaveLength(1);
    const chat = seen[0] as { response_format: { type: string; json_schema: { schema: { required: string[]; properties: Record<string, { properties: object }> } } }; messages: { content: string }[] };
    expect(chat.response_format.type).toBe("json_schema");
    const schema = chat.response_format.json_schema.schema;
    expect(schema.required).toEqual(["done", "team", "urgency"]);
    expect(Object.keys(schema.properties["done"]?.properties ?? {})).toEqual(["answer", "probability", "refused"]);
    expect(Object.keys(schema.properties["team"]?.properties ?? {})).toEqual(["label", "probabilities", "refused"]);
    expect(Object.keys(schema.properties["urgency"]?.properties ?? {})).toEqual(["value", "confidence", "refused"]);
    expect(chat.messages[1]?.content).toContain("broken");
  });

  test.each([
    ["noul", "done", { kind: "noul", value: true, confidence: 0.9 }],
    ["choice", "team", { kind: "choice", label: "b", confidence: 0.8 }],
    ["score", "urgency", { kind: "score", value: 2, confidence: 0.6 }],
  ])("a %s answer with its probability is read as ok", async (_kind, id, expected) => {
    const { result } = await ask(JSON.stringify(full));
    expect(reading(id, result)).toMatchObject({ status: "ok", answer: expected });
  });

  test.each([
    ["noul without a probability", "done", { answer: true }],
    ["choice without probabilities", "team", { label: "a" }],
    ["score without a confidence", "urgency", { value: 3 }],
  ])("%s has no confidence: invalid, never a sure answer", async (_name, id, said) => {
    const { result } = await ask(JSON.stringify({ ...full, [id]: said }));
    expect(reading(id, result).status).toBe("invalid");
  });

  test("a refused question is a refusal answer, the others stay", async () => {
    const { result } = await ask(JSON.stringify({ ...full, done: { refused: true } }));
    expect(reading("done", result)).toEqual({ status: "refusal" });
    expect(reading("team", result).status).toBe("ok");
  });

  test("a model refusal refuses every question", async () => {
    const { result } = await ask(null, "I cannot help with that");
    for (const id of Object.keys(questions)) {
      expect(reading(id, result)).toEqual({ status: "refusal" });
    }
  });

  test("a label outside the set reads as invalid", async () => {
    const { result } = await ask(JSON.stringify({ ...full, team: { label: "zzz", probabilities: { a: 0.5 } } }));
    expect(reading("team", result).status).toBe("invalid");
  });

  test.each([
    ["not JSON", "I think yes"],
    ["not an object", "[1]"],
    ["a missing question", JSON.stringify({ done: full.done })],
    ["a noul without a yes or no", JSON.stringify({ ...full, done: { probability: 0.9 } })],
    ["a probability that contradicts the answer", JSON.stringify({ ...full, done: { answer: false, probability: 0.9 } })],
    ["a choice without a label", JSON.stringify({ ...full, team: {} })],
    ["a score without a value", JSON.stringify({ ...full, urgency: {} })],
  ])("%s is an invalid_output error", async (_name, content) => {
    const { result } = await ask(content);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.InvalidOutput);
  });

  test("the chat's own error is the answer", async () => {
    const error = { kind: "transport", code: AiErrorCode.Timeout, message: "slow", retryable: true, partial: null } as const;
    expect(await decideWithChat(async () => error, request)).toBe(error);
  });

  test("usage comes from the chat result", async () => {
    const { result } = await ask(JSON.stringify(full));
    expect(isAiCallError(result) ? null : result.usage).toEqual({ input_tokens: 7, output_tokens: 3 });
  });

  test("a box question is refused before any chat call", async () => {
    const boxed = { ...request, questions: { b: { type: "box", instructions: "where?" } } } as unknown as typeof request;
    let calls = 0;
    const result = await decideWithChat(async () => {
      calls += 1;
      return chatResult("{}");
    }, boxed);
    expect(calls).toBe(0);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.UnsupportedKind);
  });
});
