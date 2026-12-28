import { z } from "zod";

import { assertNever } from "@agent-harness/protocol/Never";
import { repr } from "../Base";
import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { FactLabelsSchema, MemoryLabelsMode } from "../MemoryLabels";
import type { FactLabels } from "../MemoryLabels";
import { modelTags, normalTag, REPO_PREFIX } from "../MemoryTags";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { normalStatement } from "../MemoryText";
import { shown } from "../Truncate";
import { promptTokens } from "../TextTokens";
import type { AiUsage } from "../generation/Result";
import type { AiMessage } from "../Messages";
import type { AiPrompt } from "../Prompt";
import { AiOperationInputError, idOf, messagesOf, neutral, transcript } from "./Inputs";
import type { AiOperationInput, AiRedact } from "./Inputs";
import { FACT_EXTRACTION_PROMPT, systemOf } from "./Prompts";
import { AiFactSchema, AiFactsSchema } from "./Results";
import type { AiFact, AiFacts } from "./Results";
import { OPERATIONS } from "./Names";
import { callerOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";


export const DEFAULT_KINDS: readonly string[] = Object.freeze(["fact", "preference", "decision", "procedure"]);

export const KNOWN_CHARS = 500;
export const KNOWN_ITEMS = 100;

function knownBlock(known: readonly string[], limits: { readonly chars: number; readonly items: number }, redact?: AiRedact | null): string {
  if (known.length === 0) {
    return "";
  }
  const lines = known
    .slice(0, limits.items)
    .map((statement) => neutral(JSON.stringify(shown(redact ? redact(statement) : statement, limits.chars))));
  if (known.length > limits.items) {
    lines.push(`…[${known.length - limits.items} more statements not shown]`);
  }
  return `<known>\n${lines.join("\n")}\n</known>\n\n`;
}

function labelsBlock(labels: FactLabels | null): string {
  if (labels === null || labels.mode === MemoryLabelsMode.Off) {
    return "";
  }
  const lines = [
    ...labels.kinds.map((label) => ({ as: "kind", name: label.name, description: label.description })),
    ...labels.tags.map((label) => ({ as: "tag", name: label.name, description: label.description })),
  ].map((label) => neutral(JSON.stringify(label)));
  return lines.length === 0 ? "" : `<labels>\n${lines.join("\n")}\n</labels>\n\n`;
}

function labelsGuidance(labels: FactLabels | null): string {
  const mode = labels === null ? undefined : labels.mode;
  switch (mode) {
    case MemoryLabelsMode.Off:
      return " Give no tags: `tags` is always an empty list.";
    case MemoryLabelsMode.Existing:
      return (
        " For `tags`, use only labels listed (by `name`) in the <labels> block, when one fits; never invent a tag. " +
        "Choose the kind from the kinds listed above."
      );
    case MemoryLabelsMode.Create:
      return (
        " Prefer labels listed (by `name`) in the <labels> block, for tags and for kind, when one fits; " +
        "add a new one only when none does."
      );
    case undefined:
      return "";
    default:
      return assertNever(mode, "memory labels mode");
  }
}

export const FactItemShape = z.object({
  kind: z.string(),
  text: z.string(),
  from_messages: z.array(z.string()).default(() => []),
  tags: z.array(z.string()).default(() => []),
});
export type FactItem = z.infer<typeof FactItemShape>;
const ItemsShape = z.object({ facts: z.array(FactItemShape).default(() => []) });

function labelledTags(tags: readonly unknown[], labels: FactLabels | null, allowed: ReadonlySet<string> | null): string[] {
  if (labels?.mode === MemoryLabelsMode.Off) {
    return [];
  }
  const kept = modelTags(tags.filter((tag): tag is string => typeof tag === "string"));
  return allowed === null ? kept : kept.filter((tag) => allowed.has(tag));
}

export type FactRuleOptions = {
  readonly prompt?: AiPrompt | string | null;
  readonly redact?: AiRedact | null;
  readonly kinds?: readonly string[];
  readonly labels?: unknown;
  readonly known?: readonly string[];
  readonly knownChars?: number;
  readonly knownItems?: number;
  readonly guidance?: string;
};

export type FactExtractionOptions = AiOperationOptions & FactRuleOptions;

/** The rules of one extraction: what the model is told, what it is refused for, and which items are kept. */
export type FactRules = {
  readonly system: string;
  readonly blocks: string;
  problem(items: readonly FactItem[]): string | null;
  keep(items: readonly FactItem[]): AiFact[];
};

export function factRules(messages: readonly AiMessage[], options: FactRuleOptions): FactRules | AiCallError {
  const parsed = options.labels === undefined || options.labels === null ? null : FactLabelsSchema.safeParse(options.labels);
  if (parsed !== null && !parsed.success) {
    return refused(AiErrorCode.InvalidRequest, "labels are the session's label registry: a mode and the kinds and tags it lists");
  }
  const labels = parsed === null ? null : parsed.data;
  const fromLabels = labels !== null && labels.kinds.length > 0 ? labels.kinds.map((label) => label.name) : null;
  const names = [...(options.kinds ?? fromLabels ?? DEFAULT_KINDS)];
  const newKinds = labels?.mode === MemoryLabelsMode.Create && options.kinds === undefined;
  const allowedTags = labels === null || labels.mode !== MemoryLabelsMode.Existing ? null : new Set(labels.tags.map((label) => label.name));
  const known = options.known ?? [];
  if (names.length === 0 || names.some((kind) => typeof kind !== "string" || !kind.trim()) || new Set(names).size !== names.length) {
    return refused(AiErrorCode.InvalidRequest, "kinds are one or more distinct, non-empty strings");
  }
  const messageIds = new Set(messages.flatMap((message) => (message.id === null ? [] : [message.id])));
  const guidance = `${options.guidance ?? ""}${labelsGuidance(labels)}`.trim();
  const system = systemOf(options.prompt, FACT_EXTRACTION_PROMPT, {
    kinds: names.join(", "),
    known:
      known.length > 0
        ? " Statements already kept, or already known from memory, are listed, as JSON strings, in the <known> " +
          "block of the message: they are known, so do not extract them again, nor the same fact in other words."
        : "",
    guidance: guidance ? ` ${guidance}` : "",
  });
  if (isAiCallError(system)) {
    return system;
  }
  return {
    system,
    blocks: `${labelsBlock(labels)}${knownBlock(known, { chars: options.knownChars ?? KNOWN_CHARS, items: options.knownItems ?? KNOWN_ITEMS }, options.redact)}`,
    problem: (items) => {
      for (const item of items) {
        if (!names.includes(item.kind) && !(newKinds && normalTag(item.kind) !== null && !item.kind.trim().toLowerCase().startsWith(REPO_PREFIX))) {
          return `kind must be one of ${repr(names)}, not ${repr(item.kind)}`;
        }
        if (!item.text.trim()) {
          return "a statement is empty";
        }
        if (item.from_messages.length === 0) {
          return `say which messages ${repr(item.text.slice(0, 40))} came from`;
        }
        const unknown = item.from_messages.filter((id) => idOf(id, messageIds) === null);
        if (unknown.length > 0) {
          return `${repr(unknown)} are not message ids of the conversation`;
        }
      }
      return null;
    },
    keep: (items) => {
      const seen = new Set<string>();
      for (const statement of known) {
        seen.add(normalStatement(statement));
        seen.add(normalStatement(options.redact ? options.redact(statement) : statement));
      }
      const kept: AiFact[] = [];
      for (const item of items) {
        const key = normalStatement(item.text);
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        kept.push(
          AiFactSchema.parse({
            kind: item.kind,
            text: item.text.trim(),
            fromMessages: [...new Set(item.from_messages.map((id) => idOf(id, messageIds) as string))],
            tags: labelledTags(item.tags, labels, allowedTags),
          }),
        );
      }
      return kept;
    },
  };
}

export async function factExtraction(
  address: string,
  input: AiOperationInput,
  options: FactExtractionOptions = {},
): Promise<AiFacts | AiCallError> {
  let messages;
  try {
    messages = messagesOf(input);
  } catch (error) {
    if (error instanceof AiOperationInputError) {
      return refused(AiErrorCode.InvalidRequest, error.message);
    }
    throw error;
  }
  const rules = factRules(messages, options);
  if (isAiCallError(rules)) {
    return rules;
  }
  const who = callerOf([input], options.caller);
  const found: FactItem[] = [];
  let usage: AiUsage | null = null;
  let answeredBy = address;
  for (const part of await partsThatFit(address, messages, rules, options)) {
    const answered = await structured(address, `${rules.blocks}<conversation>\n${part}\n</conversation>`, ItemsShape, {
      system: rules.system,
      defaults: OPERATIONS["memory.extract"].defaults,
      client: options.client,
      check: (answer) => rules.problem(answer.facts),
      caller: who,
      stop: options.stop,
      settings: options.settings,
    });
    if (isAiCallError(answered)) {
      return answered;
    }
    found.push(...answered.value.facts);
    usage = usage === null ? answered.usage : addedUsage(usage, answered.usage);
    answeredBy = answered.address;
  }
  return AiFactsSchema.parse({ items: rules.keep(found), usage, address: answeredBy, caller: who });
}

function addedUsage(a: AiUsage, b: AiUsage): AiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    units: [],
  };
}

/** Schema, preamble and tags around the input. */
const CALL_OVERHEAD_TOKENS = 1_000;
const MIN_PART_TOKENS = 500;
const CHARS_PER_TOKEN = 3;

/**
 * The transcript in parts that each fit the model's input limit, cut between messages. A very long turn gives more
 * than one part; a single message larger than a part is shortened. A model with no known limit gets one part.
 */
async function partsThatFit(
  address: string,
  messages: readonly AiMessage[],
  rules: FactRules,
  options: FactExtractionOptions,
): Promise<string[]> {
  const reading = readingOf(options);
  const whole = transcript(messages, reading);
  const found = await options.client?.capabilities(address);
  const input = found === undefined || isAiCallError(found) ? undefined : found.input;
  const window = input?.maxPromptTokens ?? input?.maxTokens;
  if (window === undefined || window === null) {
    return [whole];
  }
  const reply = Number(OPERATIONS["memory.extract"].defaults.maxOutputTokens ?? 0);
  const room = Math.max(MIN_PART_TOKENS, window - reply - promptTokens(`${rules.system}\n${rules.blocks}`) - CALL_OVERHEAD_TOKENS);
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
