import type { ExtractionsRequest } from "@agent-harness/openrouter";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  AiErrorCode,
  FieldKind,
  extractionsRequest,
  readExtractions,
  type ExtractionField,
  type IAiDecider,
  isAiCallError,
  ENDPOINT_KINDS,
  OPERATIONS,
  normalStatement,
  conversationOf,
} from "@agent-harness/core";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { ExtractInput, TitleInput } from "./Chat";
import type { ExecutorAnswer, ExecutorCall, ExecutorMap, IOperationExecutor } from "./Executor";

/**
 * The extractions executor: the `extraction` endpoint of an operation's chain. A model that reads typed fields from a state
 * serves two operations, and gives back the SAME value the chat runner gives:
 *
 * - `title.generate`: one `text` field, the title. An empty or missing title is no answer.
 * - `memory.extract`: one `list` field of statements. Each becomes a fact of the first kind the operation allows, that came from the
 *   last message of the transcript (a list of strings carries neither a kind nor a source); statements already known are dropped.
 *
 * An answer that is incomplete (the state was truncated, a field has no value or the wrong type) is an `invalid_output` error, never a
 * value: the cascade then hands over to the next executor. The confidence is the least of the fields' own; absent when none gave one.
 */

/** What the executor needs of a client: `AiClient` has it. */
export type IExtractor = Pick<IAiDecider, "extract">;

export type ExtractionExecutorDeps = {
  readonly client: IExtractor;
  readonly redact: ((text: string) => string) | null;
};

/** The names of the fields this executor asks for (names in the request, not operation ids). */
const TITLE_FIELD = "title";
const STATEMENTS_FIELD = "statements";
/** The most statements read from one conversation, when the operation's `max_items` says nothing. */
const DEFAULT_STATEMENTS = 8;
const DEFAULT_WORDS = 8;
const DEFAULT_KINDS: readonly string[] = ["fact"];

function failure(code: AiErrorCode, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

function usageOf(input: number, output: number): AiUsage {
  return { inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] };
}

/** The extractions executor over `deps`: the `extraction` entry of a chain. */
export function extractionExecutor(deps: ExtractionExecutorDeps): IOperationExecutor<never, unknown> {
  return {
    async run(call: ExecutorCall<never>): Promise<ExecutorAnswer<unknown> | AiCallError> {
      if (call.executor.endpoint !== ENDPOINT_KINDS.Extraction) {
        return failure(AiErrorCode.InvalidRequest, "the extractions executor was given an entry of another endpoint");
      }
      const isTitle = call.operation === OPERATIONS["title.generate"].id;
      if (!isTitle && call.operation !== OPERATIONS["memory.extract"].id) {
        return failure(AiErrorCode.InvalidRequest, `the extractions executor does not run ${call.operation}`);
      }
      const input = call.input as TitleInput & ExtractInput;
      const read = conversationOf(input.messages, { redact: deps.redact });
      if (isAiCallError(read)) {
        return read;
      }
      const words = typeof call.options["max_words"] === "number" ? call.options["max_words"] : DEFAULT_WORDS;
      const limit = typeof call.options["max_items"] === "number" ? call.options["max_items"] : DEFAULT_STATEMENTS;
      const given = call.options["kinds"];
      const kinds = Array.isArray(given) && given.length > 0 ? (given as string[]) : DEFAULT_KINDS;
      const fields = [
        isTitle
          ? { name: TITLE_FIELD, type: FieldKind.Text, instructions: `A title for the conversation, at most ${words} words.` }
          : {
              name: STATEMENTS_FIELD,
              type: FieldKind.List,
              instructions: `Statements worth keeping beyond this conversation (${kinds.join(", ")}), one short sentence each, at most ${limit}.`,
            },
      ] as unknown as readonly ExtractionField[];
      const provider = "provider" in call.executor ? call.executor.provider : undefined;
      const request = {
        ...extractionsRequest({ model: call.model, state: read.text, fields }),
        ...(provider === undefined ? {} : { provider }),
      } as ExtractionsRequest;
      const result = await deps.client.extract(request, call.signal);
      if (isAiCallError(result)) {
        return result;
      }
      if (result.truncated === true) {
        return failure(AiErrorCode.InvalidOutput, "the extractions model read only part of the conversation");
      }
      const readings = readExtractions(fields, result);
      const confidences: number[] = [];
      for (const [name, reading] of Object.entries(readings)) {
        if (reading.status === "invalid") {
          return failure(AiErrorCode.InvalidOutput, `the extractions answer to '${name}' was not usable: ${reading.reason}`);
        }
        if (reading.confidence !== null) {
          confidences.push(reading.confidence);
        }
      }
      const usage = usageOf(result.usage.input_tokens, result.usage.output_tokens);
      const base = { usage, address: call.model, caller: null };
      const answer = {
        ...(confidences.length === 0 ? {} : { confidence: Math.min(...confidences) }),
        provider: result.provider ?? null,
        generationId: result.id ?? null,
        usage,
        ...(result.usage.cost === undefined ? {} : { cost: result.usage.cost }),
        features: { fields: fields.map((field) => field.name), characters: read.text.length },
      };
      if (isTitle) {
        const value = readings[TITLE_FIELD];
        const text = value?.status === "ok" && typeof value.value === "string" ? value.value.trim() : "";
        return text === "" ? failure(AiErrorCode.InvalidOutput, "the extractions model gave no title") : { value: { text, ...base }, ...answer };
      }
      const value = readings[STATEMENTS_FIELD];
      const listed = value?.status === "ok" && Array.isArray(value.value) ? (value.value as readonly (string | number)[]) : null;
      if (listed === null) {
        return failure(AiErrorCode.InvalidOutput, "the extractions model gave no list of statements");
      }
      const source = read.ids[read.ids.length - 1];
      const known = new Set(input.known.map((statement) => normalStatement(statement)));
      const statements = listed.map((item) => String(item).trim()).filter((item) => item !== "" && !known.has(normalStatement(item)));
      if (statements.length > 0 && source === undefined) {
        return failure(AiErrorCode.InvalidOutput, "a statement has no message to come from");
      }
      const items = statements.slice(0, limit).map((text) => ({ kind: kinds[0] as string, text, fromMessages: [source as string], tags: [] as string[] }));
      return { value: { items, ...base }, ...answer };
    },
  };
}

/** The `extraction` entry of an `ExecutorMap` over `deps.client`: given when the client can `extract`, else none (a chain naming it is passed over). */
export function extractionExecutors(deps: { readonly client: unknown; readonly redact: ((text: string) => string) | null }): ExecutorMap {
  const client = deps.client as Partial<IExtractor>;
  return typeof client.extract === "function" ? { [ENDPOINT_KINDS.Extraction]: extractionExecutor({ client: client as IExtractor, redact: deps.redact }) } : {};
}
