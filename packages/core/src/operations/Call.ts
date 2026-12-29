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


export type AiStop = AbortSignal | PromiseLike<string>;

export type AiOperationOptions = {
  readonly prompt?: AiPrompt | string | null;
  readonly client?: IAiGenerator | null;
  readonly caller?: AiCaller | null;
  readonly stop?: AiStop | null;
  readonly redact?: AiRedact | null;
  readonly toolResultChars?: number;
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
  readonly check?: ((value: T, final: boolean) => string | null) | null;
  readonly caller?: AiCaller | null;
  readonly stop?: AiStop | null;
  readonly settings?: OperationSettings;
  readonly shownRequired?: readonly string[];
  readonly unescape?: readonly (keyof T & string)[];
};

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
          return new Promise<string>(() => undefined);
        }
      })();
    }
  }

  async asked(): Promise<string | null> {
    if (this.landed === null) {
      return null;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return this.reason;
  }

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
      awaited.cancel(first.why);
      return (await running) as T | AiCallError;
    }
    return canceled(first.why);
  }
}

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
      return canceled(reason);
    }
    const generation = await stopper.race(generator.generate(chat.value, { caller }));
    if (isAiCallError(generation)) {
      return generation;
    }
    usage = sum(usage, generation.usage);
    if (generation.stopReason === AiStopReason.ContextWindow) {
      return contextWindowExceeded(generation.usage);
    }
    if (generation.stopReason === AiStopReason.MaxTokens) {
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

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _tag, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  return rest;
}

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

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
  // `a` starts empty. A sum of only some of the costs would read as the whole price, so it is dropped.
  const before = a.cost ?? (a.inputTokens + a.outputTokens + a.cacheReadTokens + a.cacheWriteTokens === 0 ? 0 : undefined);
  return {
    ...(before === undefined || b.cost === undefined ? {} : { cost: before + b.cost }),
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
