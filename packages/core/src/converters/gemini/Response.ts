// A `generateContent` answer -> ChatResult. Pure.
import type { ChatResult } from "@agent-harness/openrouter";

import { ChatFinishReason, ChatErrorType, ReasoningDetailType, fail, ok } from "../Converter";
import type { ChatError, ResponseContext, Result } from "../Converter";
import { normaliseUsage } from "../Usage";
import { statusError } from "../WireHelpers";
import { blockedPromptError, geminiError } from "./Errors";

/** The origin tag on `reasoning_details` written from Gemini's thought parts and signatures. */
export const GEMINI_REASONING_FORMAT = "google-gemini-v1";

/** The ids a signature is joined to its part by on replay: a function call's id, or one of these for text. */
export const SIGNATURE_ON_TEXT = "text";
export const SIGNATURE_ON_THOUGHT = "thought";

/** The prefix of the ids this converter makes up for function calls the model gave none (Gemini's `id` is optional). */
export const GENERATED_CALL_PREFIX = "call_";

/** `reasoning_details[].index` of the thought summary; signatures count from 1 in the order they arrive. */
export const SUMMARY_INDEX = 0;

export type GeminiPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType?: string; fileUri: string };
  functionCall?: { id?: string; name: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: unknown };
};

export type GeminiUsage = {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
  totalTokenCount?: number;
};

export type GeminiLogprobs = {
  chosenCandidates?: { token: string; logProbability: number }[];
  topCandidates?: { candidates?: { token: string; logProbability: number }[] }[];
};

export type GeminiCandidate = {
  index?: number;
  content?: { role?: string; parts?: GeminiPart[] };
  finishReason?: string;
  logprobsResult?: GeminiLogprobs;
};

export type GeminiAnswer = {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  usageMetadata?: GeminiUsage;
  modelVersion?: string;
  responseId?: string;
};

/** What the transport hands a converter: an answer, or the error body that stands in for one. */
export type GeminiResponse = GeminiAnswer | { error: { code?: number | string; message?: string; status?: string } };

/** `ResponseContext` plus what the request's report said: `parallel_tool_calls: false` is emulated by keeping the first call. */
export type GeminiResponseContext = ResponseContext & { readonly singleToolCall?: boolean };

/** Gemini `finishReason` -> `finish_reason`. `STOP` is a tool call when the candidate holds one: Gemini says STOP for both. */
export const GEMINI_FINISH: Readonly<Record<string, ChatFinishReason>> = {
  STOP: ChatFinishReason.Stop,
  FINISH_REASON_UNSPECIFIED: ChatFinishReason.Stop,
  MAX_TOKENS: ChatFinishReason.Length,
  CONTINUATION: ChatFinishReason.Length,
  SAFETY: ChatFinishReason.ContentFilter,
  RECITATION: ChatFinishReason.ContentFilter,
  BLOCKLIST: ChatFinishReason.ContentFilter,
  PROHIBITED_CONTENT: ChatFinishReason.ContentFilter,
  SPII: ChatFinishReason.ContentFilter,
  LANGUAGE: ChatFinishReason.ContentFilter,
  IMAGE_SAFETY: ChatFinishReason.ContentFilter,
  IMAGE_PROHIBITED_CONTENT: ChatFinishReason.ContentFilter,
  IMAGE_RECITATION: ChatFinishReason.ContentFilter,
};

export function finishOf(reason: string | undefined, hasToolCalls: boolean): ChatFinishReason {
  const finish = reason === undefined ? ChatFinishReason.Stop : (GEMINI_FINISH[reason] ?? ChatFinishReason.Error);
  return finish === ChatFinishReason.Stop && hasToolCalls ? ChatFinishReason.ToolCalls : finish;
}

/**
 * `prompt_tokens` is `promptTokenCount` (it includes the cached tokens) plus the tokens a tool added; `completion_tokens` is
 * `candidatesTokenCount` PLUS `thoughtsTokenCount`, which Gemini reports apart. The arithmetic is `normaliseUsage`'s.
 */
export function geminiUsage(usage: GeminiUsage): NonNullable<ChatResult["usage"]> {
  return normaliseUsage({
    inputTokens: (usage.promptTokenCount ?? 0) + (usage.toolUsePromptTokenCount ?? 0),
    outputTokens: usage.candidatesTokenCount ?? 0,
    ...(usage.cachedContentTokenCount === undefined ? {} : { cacheReadTokens: usage.cachedContentTokenCount }),
    ...(usage.thoughtsTokenCount === undefined ? {} : { reasoningTokens: usage.thoughtsTokenCount }),
    inputExcludesCache: false,
    reasoningInCompletion: false,
  });
}

type Message = ChatResult["choices"][number]["message"];
type Detail = NonNullable<Message["reasoning_details"]>[number];
type ToolCall = NonNullable<Message["tool_calls"]>[number];
type Logprobs = NonNullable<ChatResult["choices"][number]["logprobs"]>;

function logprobsOf(result: GeminiLogprobs | undefined): Logprobs | undefined {
  if (result?.chosenCandidates === undefined) {
    return undefined;
  }
  return {
    content: result.chosenCandidates.map((chosen, at) => ({
      token: chosen.token,
      logprob: chosen.logProbability,
      bytes: null,
      top_logprobs: (result.topCandidates?.[at]?.candidates ?? []).map((top) => ({ token: top.token, logprob: top.logProbability, bytes: null })),
    })),
  };
}

export function fromGeminiResponse(res: GeminiResponse, ctx: GeminiResponseContext): Result<ChatResult, ChatError> {
  if ("error" in res) {
    return fail(geminiError({ body: res }));
  }
  const candidate = res.candidates?.[0];
  if (candidate === undefined) {
    const reason = res.promptFeedback?.blockReason;
    return fail(reason === undefined ? statusError(502, "the provider answered with no candidate", ChatErrorType.Server) : blockedPromptError(reason, res.promptFeedback?.blockReasonMessage));
  }
  const text: string[] = [];
  const reasoning: string[] = [];
  const details: Detail[] = [];
  const toolCalls: ToolCall[] = [];
  let signatures = 0;
  for (const part of candidate.content?.parts ?? []) {
    let anchor = part.thought === true ? SIGNATURE_ON_THOUGHT : SIGNATURE_ON_TEXT;
    if (part.functionCall !== undefined) {
      if (ctx.singleToolCall === true && toolCalls.length > 0) {
        continue;
      }
      const id = part.functionCall.id ?? ctx.ids.next(GENERATED_CALL_PREFIX);
      toolCalls.push({ id, type: "function", function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) } });
      anchor = id;
    } else if (part.text !== undefined && part.thought === true) {
      reasoning.push(part.text);
      const held = details.find((detail) => detail.type === ReasoningDetailType.Summary);
      if (held !== undefined && held.type === ReasoningDetailType.Summary) {
        held.summary += part.text;
      } else {
        details.push({ type: ReasoningDetailType.Summary, summary: part.text, format: GEMINI_REASONING_FORMAT, index: SUMMARY_INDEX });
      }
    } else if (part.text !== undefined) {
      text.push(part.text);
    }
    if (part.thoughtSignature !== undefined) {
      details.push({ type: ReasoningDetailType.Encrypted, data: part.thoughtSignature, id: anchor, format: GEMINI_REASONING_FORMAT, index: ++signatures });
    }
  }
  const finish = finishOf(candidate.finishReason, toolCalls.length > 0);
  const content = text.join("");
  const logprobs = logprobsOf(candidate.logprobsResult);
  const message: Message = {
    role: "assistant",
    content: content === "" && toolCalls.length > 0 ? null : content,
    ...(reasoning.length > 0 ? { reasoning: reasoning.join("") } : {}),
    ...(details.length > 0 ? { reasoning_details: details } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
  return ok({
    id: ctx.id,
    object: "chat.completion",
    created: ctx.created,
    model: res.modelVersion ?? ctx.model.id,
    choices: [{ index: 0, finish_reason: finish, message, ...(logprobs === undefined ? {} : { logprobs }) }],
    system_fingerprint: null,
    ...(res.usageMetadata === undefined ? {} : { usage: geminiUsage(res.usageMetadata) }),
  });
}
