import { isAiCallError } from "../generation/Result";
import type { AiUsage } from "../generation/Result";
import type { AiMessage } from "../Messages";
import { promptTokens } from "../TextTokens";
import { shown } from "../Truncate";
import type { AiOperationOptions } from "./Call";
import { transcript } from "./Inputs";
import type { TranscriptOptions } from "./Inputs";

/** Schema, preamble and tags around the input. */
const CALL_OVERHEAD_TOKENS = 1_000;
const MIN_PART_TOKENS = 500;
const CHARS_PER_TOKEN = 3;

export type PartsLimits = {
  readonly client?: AiOperationOptions["client"];
  readonly reading: TranscriptOptions;
  /** The most tokens of the reply. */
  readonly reply: number;
  /** The local tokens of everything the call sends beside the transcript. */
  readonly fixedTokens: number;
  /** Provider tokens for one local token, when known. */
  readonly tokenFactor?: number;
};

/**
 * The transcript in parts that each fit the model's input limit, cut between messages. A very long turn gives more
 * than one part; a single message larger than a part is shortened. A model with no known limit gets one part.
 */
export async function partsThatFit(address: string, messages: readonly AiMessage[], limits: PartsLimits): Promise<string[]> {
  const { reading } = limits;
  const whole = transcript(messages, reading);
  const found = await limits.client?.capabilities(address);
  const input = found === undefined || isAiCallError(found) ? undefined : found.input;
  const window = input?.maxPromptTokens ?? input?.maxTokens;
  if (window === undefined || window === null) {
    return [whole];
  }
  const fits = Math.floor((window - limits.reply) / Math.max(1, limits.tokenFactor ?? 1));
  const room = Math.max(MIN_PART_TOKENS, fits - limits.fixedTokens - CALL_OVERHEAD_TOKENS);
  if (promptTokens(whole) <= room) {
    return [whole];
  }
  const parts: string[] = [];
  let lines: string[] = [];
  let spent = 0;
  for (const message of messages) {
    let line = transcript([message], reading);
    if (line === "") continue;
    let cost = promptTokens(line);
    if (cost > room) {
      line = shown(line, room * CHARS_PER_TOKEN);
      cost = Math.min(room, promptTokens(line));
    }
    if (spent + cost > room && lines.length > 0) {
      parts.push(lines.join("\n"));
      lines = [];
      spent = 0;
    }
    lines.push(line);
    spent += cost;
  }
  if (lines.length > 0) {
    parts.push(lines.join("\n"));
  }
  return parts;
}

/** The usage of the calls of one operation that read its input in parts. */
export function addedUsage(a: AiUsage | null, b: AiUsage): AiUsage {
  return a === null
    ? b
    : {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
        cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
        units: [],
        // A sum of only some of the costs would read as the whole price.
        ...(a.cost === undefined || b.cost === undefined ? {} : { cost: a.cost + b.cost }),
      };
}
