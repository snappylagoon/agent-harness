import { z } from "zod";

import type { AiCaller } from "../Caller";
import { defaultClient } from "../bindings";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import type { IAiGenerator } from "../Execution";
import { AiCall } from "../generation/Call";
import { toChatRequest } from "../converters/Chat";
import { AiStopReason, aiCallError, isAiCallError } from "../generation/Result";
import type { AiUsage } from "../generation/Result";
import type { AiResolvedTextSettings } from "../generation/Settings";
import { contextWindowExceeded } from "../generation/Streaming";
import { AiRole, aiMessageFromText, aiMessageText } from "../Messages";
import type { AiMessage } from "../Messages";
import type { AiPrompt } from "../Prompt";
import type { AiRedact } from "./Inputs";
import { resolved } from "./Settings";
import type { OperationSettings } from "./Settings";
import { AiErrorCode } from "../ErrorCodes";

/**
 * `structured`: one model call whose answer is a typed value, the primitive every operation is built on.
 *
 * The model is told, in the system message, to answer with only a JSON object matching a schema, and a model that
 * produces structured output natively is also given the schema as its `responseFormat`. The answer is parsed (a code
 * fence or a sentence around the object is tolerated) and validated; if it does not fit, or a `check` the operation
 * supplies finds it wrong, the model is shown what was wrong and asked **once** more, and then the call is an
 * `AiCallError` (`invalid_output`): never a guess. The usage of both attempts is summed. A model that cannot produce
 * structured output natively takes the same path with the schema in the prompt alone.
 *
 * Python's `**settings` is the `settings` object here (camelCase knobs: `maxOutputTokens`, `temperature`, ...).
 */

/**
 * A cancel the operation can be stopped by: an `AbortSignal` (the reason is its `reason` when that is a string), or a
 * promise that finishes with the reason (Python's awaitable). Either way the model call in flight is stopped and the
 * result is the `canceled` error; no further call is started.
 */
export type AiStop = AbortSignal | PromiseLike<string>;

/** The options every operation takes beside its own. */
export type AiOperationOptions = {
  /** Replaces the default prompt: an `AiPrompt` declaring the same parameters, or a plain string. */
  readonly prompt?: AiPrompt | string | null;
  /** Any `IAiGenerator`. Without it, the default client for the known providers is built on first use. */
  readonly client?: IAiGenerator | null;
  /** Whom it is for; without one, whom the input is answering. Never sent to a provider. */
  readonly caller?: AiCaller | null;
  readonly stop?: AiStop | null;
  /** Applied to what was said (never to the ids) before it is sent. */
  readonly redact?: AiRedact | null;
  /** The most of one tool result the model is shown; the rest is marked as not shown (default 2000). */
  readonly toolResultChars?: number;
  /** Generation settings replacing an operation's defaults (`maxOutputTokens`, `temperature`, `reasoning`, ...). */
  readonly settings?: OperationSettings;
};

export type AiStructured<T> = {
  readonly value: T;
  readonly usage: AiUsage;
  readonly address: string;
  readonly caller: AiCaller | null;
};

export type StructuredOptions<T> = {
  readonly system: string;
  readonly defaults: OperationSettings;
  readonly client?: IAiGenerator | null;
  /**
   * What is wrong with a parsed answer, or `null`. `final` is true on the last attempt (the one after the correction): a
   * check that would rather keep an answer than fail the call lets it through then.
   */
  readonly check?: ((value: T, final: boolean) => string | null) | null;
  readonly caller?: AiCaller | null;
  readonly stop?: AiStop | null;
  readonly settings?: OperationSettings;
  /**
   * Keys the schema SHOWN to the model lists as required though the parser has a default for them: a small model then writes
   * the key (it left out a defaulted one 4 times in 5), and one that does not still parses.
   */
  readonly shownRequired?: readonly string[];
  /**
   * String fields of the answer a model may have escaped twice (`unescapedQuotes`), repaired once here, before `check` and the
   * caller see the value.
   */
  readonly unescape?: readonly (keyof T & string)[];
};

/** The client for the known providers, built on first use: an operation called with no client works on its own. */
export function defaultGenerator(): IAiGenerator {
  return defaultClient();
}

export function canceled(reason: string | null | undefined): AiCallError {
  return aiCallError({
    kind: AiCallErrorKind.Canceled,
    code: AiErrorCode.Canceled,
    message: reason || "canceled",
    retryable: false,
  });
}

/**
 * The cancel, consumed once and shared by every call the operation makes, so a cancel that came during the first call
 * is seen before a second is started.
 */
class Stopper {
  private reason: string | null = null;
  private readonly landed: Promise<string> | null;

  constructor(stop: AiStop | null | undefined) {
    if (stop === null || stop === undefined) {
      this.landed = null;
    } else if ("aborted" in stop) {
      this.landed = new Promise<string>((resolve) => {
        const fire = (): void => {
          const why = stop.reason;
          this.reason = typeof why === "string" && why ? why : "canceled";
          resolve(this.reason);
        };
        if (stop.aborted) {
          fire();
        } else {
          stop.addEventListener("abort", fire, { once: true });
        }
      });
    } else {
      this.landed = (async (): Promise<string> => {
        try {
          const why = await stop;
          this.reason = why || "canceled";
          return this.reason;
        } catch {
          // A stop that failed never says to cancel.
          return new Promise<string>(() => undefined);
        }
      })();
    }
  }

  /** The reason, when a cancel has been asked for (a pending one is given a turn of the loop to land). */
  async asked(): Promise<string | null> {
    if (this.landed === null) {
      return null;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return this.reason;
  }

  /**
   * `awaited`, unless the cancel comes first: then the model call is stopped (the call's own cancel, so the provider
   * stops) and the result is the `canceled` error.
   */
  async race<T>(awaited: PromiseLike<T>): Promise<T | AiCallError> {
    const running = Promise.resolve(awaited);
    if (this.landed === null) {
      return running;
    }
    const landed = this.landed;
    const first = await Promise.race([
      (async () => ({ done: true as const, value: await running }))(),
      (async () => ({ done: false as const, why: await landed }))(),
    ]);
    if (first.done) {
      return first.value;
    }
    if (awaited instanceof AiCall) {
      // An `AiCall` ends with the `canceled` value once the provider has stopped.
      awaited.cancel(first.why);
      return (await running) as T | AiCallError;
    }
    return canceled(first.why);
  }
}

/** `user` (the data) answered as a `schema`, under `system`. */
export async function structured<T>(
  address: string,
  user: string,
  schema: z.ZodType<T>,
  options: StructuredOptions<T>,
): Promise<AiStructured<T> | AiCallError> {
  const stopper = new Stopper(options.stop);
  return runStructured(address, user, schema, options, stopper);
}

async function runStructured<T>(
  address: string,
  user: string,
  schema: z.ZodType<T>,
  options: StructuredOptions<T>,
  stopper: Stopper,
): Promise<AiStructured<T> | AiCallError> {
  const early = await stopper.asked();
  if (early !== null) {
    return canceled(early);
  }
  const generator = options.client ?? defaultGenerator();
  const jsonSchema = shownRequired(jsonSchemaOf(schema), options.shownRequired ?? []);
  const prepared = await stopper.race(resolved(generator, address, options.defaults, options.settings ?? {}, jsonSchema));
  if (isAiCallError(prepared)) {
    return prepared;
  }
  let textSettings = prepared.settings;
  // the output cap is raised once when the model stops on it (see below)
  let raised = false;
  const told =
    `${options.system}\n\nReply with only a JSON object that matches this JSON schema, and nothing else:\n` +
    JSON.stringify(jsonSchema);
  const caller = options.caller ?? null;
  const messages: AiMessage[] = [aiMessageFromText(AiRole.USER, user, { caller })];
  let usage: AiUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] };
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const chat = toChatRequest({
      system: aiMessageFromText(AiRole.SYSTEM, told),
      messages: [...messages],
      settings: textSettings,
    });
    if (!chat.ok) {
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: `${chat.error.field}: ${chat.error.message}`, retryable: false });
    }
    const reason = await stopper.asked();
    if (reason !== null) {
      // A cancel never starts another call.
      return canceled(reason);
    }
    const generation = await stopper.race(generator.generate(chat.value, { caller }));
    if (isAiCallError(generation)) {
      return generation;
    }
    usage = sum(usage, generation.usage);
    if (generation.stopReason === AiStopReason.ContextWindow) {
      // A binding that does not judge it as an error.
      return contextWindowExceeded(generation.usage);
    }
    if (generation.stopReason === AiStopReason.MaxTokens) {
      // What stopped on the limit is never used, but a more thorough model than the cap was sized for (seen live: Sonnet 5.5,
      // 3 summaries in 7 at 669 tokens) is given ONE more try with the cap doubled, bounded by the model's own maximum.
      const more = raised ? null : await raisedCap(generator, address, textSettings);
      if (more === null) {
        return aiCallError({
          kind: AiCallErrorKind.Request,
          code: AiErrorCode.InvalidOutput,
          message:
            `the model ran out of output tokens (${textSettings.maxOutputTokens}) before it finished: ` +
            "give a larger `maxOutputTokens` (thinking counts against it)",
          retryable: false,
        });
      }
      raised = true;
      textSettings = more;
      // the retry is not the correction: it does not use up an attempt
      attempt -= 1;
      continue;
    }
    const parsed = parsedAs(aiMessageText(generation.message), schema);
    if (!parsed.ok) {
      problem = parsed.problem;
    } else {
      const value = repaired(parsed.value, options.unescape ?? []);
      const wrong = options.check ? options.check(value, attempt === 1) : null;
      if (wrong === null) {
        return { value, usage, address, caller };
      }
      problem = wrong;
    }
    if (attempt === 0) {
      messages.push(
        generation.message,
        aiMessageFromText(
          AiRole.USER,
          `That did not fit: ${problem}. Reply again with only the JSON object, corrected.`,
          { caller },
        ),
      );
    }
  }
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: AiErrorCode.InvalidOutput,
    message: `the model's answer did not fit after one correction: ${problem}`,
    retryable: false,
  });
}

/**
 * A summary string a model escaped twice: the text holds `\"` sequences and no bare `"` (seen live, Sonnet 5.5:
 * `Never use the word \"synergy\".` in the stored text). Then each `\"` is a plain quote. Text with any unescaped quote is
 * left as it is, so a deliberate backslash before a quote in code is never touched.
 */
function unescapedQuotes(text: string): string {
  if (!text.includes('\\"')) {
    return text;
  }
  const bare = /(^|[^\\])"/.test(text);
  return bare ? text : text.replaceAll('\\"', '"');
}

function repaired<T>(value: T, fields: readonly (keyof T & string)[]): T {
  if (fields.length === 0) {
    return value;
  }
  const copy = { ...value };
  for (const field of fields) {
    const text = copy[field];
    if (typeof text === "string") {
      copy[field] = unescapedQuotes(text) as T[keyof T & string];
    }
  }
  return copy;
}

/**
 * The settings with the output cap doubled and held to the model's maximum, or null when there is no room to raise it
 * (the cap is already the model's maximum, or the model's settings refuse the new value).
 */
async function raisedCap(
  generator: IAiGenerator,
  address: string,
  settings: AiResolvedTextSettings,
): Promise<AiResolvedTextSettings | null> {
  const current = settings.maxOutputTokens;
  if (typeof current !== "number") {
    return null;
  }
  const capabilities = await generator.capabilities(address);
  if (isAiCallError(capabilities)) {
    return null;
  }
  const limit = capabilities.output.maxTokens;
  const wanted = limit === undefined ? current * 2 : Math.min(current * 2, limit);
  if (wanted <= current) {
    return null;
  }
  const changed = await generator.textSettings(address, { ...settings, maxOutputTokens: wanted });
  return isAiCallError(changed) ? null : changed;
}

function shownRequired(schema: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  if (keys.length === 0) {
    return schema;
  }
  const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
  return { ...schema, required: [...required, ...keys.filter((key) => !required.includes(key))] };
}

/** The schema as the JSON schema the model is told, input side (what the model writes), without the `$schema` tag. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _tag, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  return rest;
}

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/** The answer as `schema`, or what is wrong with it, in words. */
function parsedAs<T>(text: string, schema: z.ZodType<T>): Parsed<T> {
  const body = jsonOf(text);
  if (body === null) {
    return { ok: false, problem: "it is not a JSON object" };
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { ok: false, problem: "it is not valid JSON" };
  }
  const result = schema.safeParse(data);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  const first = result.error.issues[0];
  const where = (first?.path ?? []).join(".");
  return { ok: false, problem: `${where ? `${where}: ` : ""}${first?.message ?? "invalid"}` };
}

/**
 * The JSON object in `text`: the text itself, or what is between the first `{` and the last `}` (a fence or a sentence
 * around it).
 */
export function jsonOf(text: string): string | null {
  const stripped = text.trim();
  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    return stripped;
  }
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  return start >= 0 && start < end ? stripped.slice(start, end + 1) : null;
}

function sum(a: AiUsage, b: AiUsage): AiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(a.cacheWrite1hTokens === undefined && b.cacheWrite1hTokens === undefined
      ? {}
      : { cacheWrite1hTokens: (a.cacheWrite1hTokens ?? 0) + (b.cacheWrite1hTokens ?? 0) }),
    units: [],
  };
}
