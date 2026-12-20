
import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";

import { requestError } from "../bindings/Errors";
import type { ChatRequest, ChatResult } from "../converters/Converter";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import type { ChatRoute, IAiBinding } from "../Execution";
import { isAiCallError } from "../generation/Result";
import { AiParameter, supports, supportsStructuredOutput } from "../models/Capabilities";
import type { AiModelCapabilities } from "../models/Capabilities";
import { REFUSAL_ANSWER } from "./Answers";
import { readDecisionJson } from "./DecisionReader";
import type { DecisionParse } from "./DecisionReader";
import { BOX_QUESTION, QuestionKind, boxQuestionRefusal } from "./Questions";

type WireQuestion = DecisionsRequest["questions"][string];
type WireAnswer = DecisionsResult["answers"][string];
type Json = Record<string, unknown>;

export type ChatCaller = (request: ChatRequest) => Promise<ChatResult | AiCallError>;

export type DecisionJsonMode = "auto" | "structured" | "plain";

export type DecisionHow = { readonly mode: "structured" | "plain"; readonly parse: DecisionParse | "retry" };

export type DecisionsOutcome = DecisionsResult & { how?: DecisionHow };

export type DecisionCallOptions = { readonly jsonMode?: DecisionJsonMode };

export function chooseDecisionMode(capabilities: AiModelCapabilities | undefined, override?: DecisionJsonMode): "structured" | "plain" {
  if (override === "structured" || override === "plain") {
    return override;
  }
  return capabilities === undefined || supportsStructuredOutput(capabilities) ? "structured" : "plain";
}

const SCHEMA_NAME = "decisions";

const SYSTEM_TEXT =
  "You answer typed questions about a state. Reply with one JSON object that has one key per question id, in the shape the " +
  "schema gives for that question. Answer only from the state. Give a probability or confidence only when you can estimate " +
  'one; leave it out otherwise. If you cannot answer a question, set "refused" to true for it.';

function invalidOutput(reason: string): AiCallError {
  return requestError(AiErrorCode.InvalidOutput, `the model's decision was not usable: ${reason}`);
}

function probabilitySchema(): Json {
  return { type: "number", minimum: 0, maximum: 1 };
}

function questionSchema(question: WireQuestion): Json {
  const refused = { type: "boolean" };
  if (question.type === QuestionKind.Noul) {
    return {
      type: "object",
      properties: { answer: { type: "boolean" }, probability: probabilitySchema(), refused },
      additionalProperties: false,
    };
  }
  if (question.type === QuestionKind.Choice) {
    const labels = Object.keys((question as { criteria: Json }).criteria);
    return {
      type: "object",
      properties: {
        label: { type: "string", enum: labels },
        probabilities: {
          type: "object",
          properties: Object.fromEntries(labels.map((label) => [label, probabilitySchema()])),
          additionalProperties: false,
        },
        refused,
      },
      additionalProperties: false,
    };
  }
  return {
    type: "object",
    properties: { value: { type: "number" }, confidence: probabilitySchema(), refused },
    additionalProperties: false,
  };
}

function userText(request: DecisionsRequest): string {
  const state = typeof request.state === "string" ? request.state : JSON.stringify(request.state);
  const questions = Object.entries(request.questions).map(([id, question]) => {
    const wire = question as { type: string; instructions?: string; criteria?: unknown };
    return { id, type: wire.type, instructions: wire.instructions ?? "", criteria: wire.criteria ?? null };
  });
  return `State:\n${state}\n\nQuestions:\n${JSON.stringify(questions, null, 2)}`;
}

export function llmDecisionChatRequest(request: DecisionsRequest): ChatRequest {
  const ids = Object.keys(request.questions);
  const schema: Json = {
    type: "object",
    properties: Object.fromEntries(ids.map((id) => [id, questionSchema(request.questions[id] as WireQuestion)])),
    required: ids,
    additionalProperties: false,
  };
  return {
    model: request.model,
    messages: [
      { role: "system", content: SYSTEM_TEXT },
      { role: "user", content: userText(request) },
    ],
    temperature: 0,
    stream: false,
    response_format: { type: "json_schema", json_schema: { name: SCHEMA_NAME, schema } },
  };
}

const PLAIN_SYSTEM_TEXT =
  "You answer typed questions about a state. Reply with the JSON object only: no prose, no code fence. The object has one key " +
  "per question id. Answer only from the state. Give a probability or confidence only when you can estimate one; leave it out " +
  'otherwise. If you cannot answer a question, set "refused" to true for it.';

function plainShape(question: WireQuestion): { shape: string; example: Json } {
  if (question.type === QuestionKind.Noul) {
    return { shape: '{"answer": true or false, "probability": number 0..1 (optional), "refused": true (optional)}', example: { answer: true, probability: 0.9 } };
  }
  if (question.type === QuestionKind.Choice) {
    const labels = Object.keys((question as { criteria: Json }).criteria);
    return {
      shape: `{"label": one of ${JSON.stringify(labels)}, "probabilities": {label: number 0..1} (optional), "refused": true (optional)}`,
      example: { label: labels[0] ?? "", probabilities: Object.fromEntries(labels.slice(0, 1).map((label) => [label, 0.8])) },
    };
  }
  return { shape: '{"value": number, "confidence": number 0..1 (optional), "refused": true (optional)}', example: { value: 1, confidence: 0.8 } };
}

function plainSystemText(request: DecisionsRequest): string {
  const lines: string[] = [];
  const example: Json = {};
  for (const [id, question] of Object.entries(request.questions)) {
    const { shape, example: sample } = plainShape(question as WireQuestion);
    lines.push(`- "${id}": ${shape}`);
    example[id] = sample;
  }
  return `${PLAIN_SYSTEM_TEXT}\n\nShape of each answer:\n${lines.join("\n")}\n\nExample of a valid reply:\n${JSON.stringify(example)}`;
}

export function llmDecisionPlainRequest(request: DecisionsRequest): ChatRequest {
  return {
    model: request.model,
    messages: [
      { role: "system", content: plainSystemText(request) },
      { role: "user", content: userText(request) },
    ],
    temperature: 0,
    stream: false,
  };
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(result: ChatResult): string | AiCallError {
  const message = result.choices[0]?.message;
  if (message === undefined) {
    return invalidOutput("the answer had no choice");
  }
  const content = message.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part as { text?: unknown }).text)
      .filter((text): text is string => typeof text === "string")
      .join("");
  }
  return invalidOutput("the answer had no text");
}

function answerOf(id: string, question: WireQuestion, said: unknown): WireAnswer | AiCallError {
  if (!isRecord(said)) {
    return invalidOutput(`'${id}' is not an object`);
  }
  if (said["refused"] === true) {
    return { type: REFUSAL_ANSWER };
  }
  if (question.type === QuestionKind.Noul) {
    const given = said["probability"];
    if (typeof said["answer"] !== "boolean") {
      return invalidOutput(`'${id}' has no yes or no`);
    }
    if (given === undefined || given === null) {
      return { type: QuestionKind.Noul, noul: said["answer"] ? 1 : 0, confidence: Number.NaN };
    }
    if (typeof given !== "number") {
      return invalidOutput(`'${id}' has a probability that is not a number`);
    }
    if (given !== 0.5 && said["answer"] !== given > 0.5) {
      return invalidOutput(`'${id}' says ${String(said["answer"])} with probability ${given}`);
    }
    return { type: QuestionKind.Noul, noul: given };
  }
  if (question.type === QuestionKind.Choice) {
    if (typeof said["label"] !== "string") {
      return invalidOutput(`'${id}' has no label`);
    }
    const probabilities = said["probabilities"];
    return {
      type: QuestionKind.Choice,
      choice: said["label"],
      ...(isRecord(probabilities) ? { probabilities: probabilities as Record<string, number> } : {}),
    };
  }
  if (question.type === BOX_QUESTION) {
    return invalidOutput(`'${id}' is a box question`);
  }
  if (typeof said["value"] !== "number") {
    return invalidOutput(`'${id}' has no value`);
  }
  const confidence = said["confidence"];
  return {
    type: QuestionKind.Score,
    score: said["value"],
    ...(typeof confidence === "number" ? { confidence } : {}),
  };
}

export function decisionsFromChat(request: DecisionsRequest, result: ChatResult): DecisionsOutcome | AiCallError {
  let parse: DecisionParse | undefined;
  const message = result.choices[0]?.message;
  const answers: Record<string, WireAnswer> = {};
  const refusal = message?.refusal;
  if (typeof refusal === "string" && refusal !== "") {
    for (const id of Object.keys(request.questions)) {
      answers[id] = { type: REFUSAL_ANSWER };
    }
  } else {
    const text = textOf(result);
    if (isAiCallError(text)) {
      return text;
    }
    const read = readDecisionJson(text);
    if (!read.ok) {
      return invalidOutput(read.reason);
    }
    parse = read.parse;
    const parsed = read.value;
    for (const [id, question] of Object.entries(request.questions)) {
      if (!(id in parsed)) {
        return invalidOutput(`no answer for '${id}'`);
      }
      const answer = answerOf(id, question, parsed[id]);
      if (isAiCallError(answer)) {
        return answer;
      }
      answers[id] = answer;
    }
  }
  return {
    model: result.model,
    answers,
    usage: { input_tokens: result.usage?.prompt_tokens ?? 0, output_tokens: result.usage?.completion_tokens ?? 0 },
    ...(parse === undefined ? {} : { how: { mode: "structured", parse } }),
  } as DecisionsOutcome;
}

function replyText(result: ChatResult): string {
  const text = textOf(result);
  return typeof text === "string" ? text : "";
}

export async function decideWithChat(
  chat: ChatCaller,
  request: DecisionsRequest,
  mode: "structured" | "plain" = "structured",
): Promise<DecisionsOutcome | AiCallError> {
  const refusal = boxQuestionRefusal(request);
  if (refusal !== null) {
    return refusal;
  }
  const asked = mode === "plain" ? llmDecisionPlainRequest(request) : llmDecisionChatRequest(request);
  const result = await chat(asked);
  if (isAiCallError(result)) {
    return result;
  }
  const decided = decisionsFromChat(request, result);
  if (!isAiCallError(decided)) {
    return decided.how === undefined ? decided : { ...decided, how: { mode, parse: decided.how.parse } };
  }
  if (mode === "structured" || decided.code !== AiErrorCode.InvalidOutput) {
    return decided;
  }
  const again = await chat({
    ...asked,
    messages: [
      ...asked.messages,
      { role: "assistant", content: replyText(result) },
      { role: "user", content: `${decided.message}. Reply again with the JSON object only.` },
    ],
  });
  if (isAiCallError(again)) {
    return again;
  }
  const second = decisionsFromChat(request, again);
  return isAiCallError(second) ? second : { ...second, how: { mode, parse: "retry" } };
}

export async function chatFromStream(binding: IAiBinding, request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError> {
  let text = "";
  let refusal = "";
  let model = request.model;
  let id = "";
  let finish: string = "stop";
  let usage: ChatResult["usage"];
  let chunks = 0;
  const asked = request.temperature === 0 ? { ...request, temperature: 0.1 } : request;
  for await (const item of binding.stream({ ...asked, stream: true }, route, signal)) {
    if (isAiCallError(item)) {
      return item;
    }
    const chunk = item.chunk as { id?: string; model?: string; usage?: ChatResult["usage"]; choices?: { delta?: { content?: unknown; refusal?: unknown }; finish_reason?: string | null }[] };
    chunks += 1;
    id = chunk.id ?? id;
    model = chunk.model ?? model;
    usage = chunk.usage ?? usage;
    const choice = chunk.choices?.[0];
    if (typeof choice?.delta?.content === "string") {
      text += choice.delta.content;
    }
    if (typeof choice?.delta?.refusal === "string") {
      refusal += choice.delta.refusal;
    }
    if (typeof choice?.finish_reason === "string") {
      finish = choice.finish_reason;
    }
  }
  if (chunks === 0) {
    return requestError(AiErrorCode.UnsupportedKind, `provider '${route.provider.id}' answered no chat stream, so it serves no decisions`);
  }
  return {
    id,
    object: "chat.completion",
    created: 0,
    model,
    choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: text, ...(refusal === "" ? {} : { refusal }) } }],
    ...(usage === undefined ? {} : { usage }),
  } as unknown as ChatResult;
}

function withoutUnlistedTemperature(chat: ChatRequest, capabilities: AiModelCapabilities | undefined): ChatRequest {
  if (capabilities === undefined || chat.temperature === undefined || supports(capabilities, AiParameter.Temperature)) {
    return chat;
  }
  const { temperature: _dropped, ...rest } = chat;
  return rest as ChatRequest;
}

export function llmDecisionBackend(binding: IAiBinding, capabilities?: AiModelCapabilities): IAiBinding {
  const generate = binding.generate?.bind(binding) ?? ((request: ChatRequest, route: ChatRoute, signal?: AbortSignal) => chatFromStream(binding, request, route, signal));
  return Object.assign(Object.create(binding) as IAiBinding, {
    decide: (request: DecisionsRequest, route: ChatRoute, signal?: AbortSignal, options?: DecisionCallOptions) =>
      decideWithChat((chat) => generate(withoutUnlistedTemperature(chat, capabilities), route, signal), request, chooseDecisionMode(capabilities, options?.jsonMode)),
  });
}
