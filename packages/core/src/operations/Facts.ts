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
import { AiOperationInputError, idOf, messagesOf, neutral, transcript } from "./Inputs";
import type { AiOperationInput, AiRedact } from "./Inputs";
import { FACT_EXTRACTION_PROMPT, systemOf } from "./Prompts";
import { AiFactSchema, AiFactsSchema } from "./Results";
import type { AiFact, AiFacts } from "./Results";
import { OPERATIONS } from "./Names";
import { callerOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/**
 * `factExtraction`: the statements worth keeping from a conversation, each with a kind, where it came from, and up to
 * five short topic tags the model proposes (normalised, the platform's `repo:` namespace dropped: `modelTags`).
 */

export const DEFAULT_KINDS: readonly string[] = Object.freeze(["fact", "preference", "decision", "procedure"]);

/** Of one kept statement a prompt carries, unless the caller says otherwise. */
export const KNOWN_CHARS = 500;
/** Of the statements already kept, unless the caller says otherwise. */
export const KNOWN_ITEMS = 100;

/**
 * What is already kept, as data in the user message (never in the system text: a stored fact came from a conversation
 * nobody vouched for): one JSON string each, in a `<known>` block. A statement longer than `chars` is cut and the cut is
 * marked; statements beyond the first `items` are left out and a last line says how many.
 */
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

/**
 * The labels the model may choose from, as data in the user message (a description is a person's text: never in the system
 * text): one JSON object per line in a `<labels>` block, the categories (`as: kind`) and the tags (`as: tag`).
 */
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

/** What the prompt says about labels, by mode (`guidance` text, appended to the prompt). */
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

// The model's own keys are `from_messages` and `tags` (the prompt names them).
const ItemShape = z.object({
  kind: z.string(),
  text: z.string(),
  from_messages: z.array(z.string()).default(() => []),
  // Optional: an answer without them (or a prompt that does not ask) is still valid.
  tags: z.array(z.string()).default(() => []),
});
const ItemsShape = z.object({ facts: z.array(ItemShape).default(() => []) });

/** The tags the model gave, kept: none in mode `off`, only the registry's in mode `existing`. */
function labelledTags(tags: readonly unknown[], labels: FactLabels | null, allowed: ReadonlySet<string> | null): string[] {
  if (labels?.mode === MemoryLabelsMode.Off) {
    return [];
  }
  const kept = modelTags(tags.filter((tag): tag is string => typeof tag === "string"));
  return allowed === null ? kept : kept.filter((tag) => allowed.has(tag));
}

export type FactExtractionOptions = AiOperationOptions & {
  /** The kinds a statement may be (the labels' categories when `labels` is given, else `DEFAULT_KINDS`). A list given here is closed. */
  readonly kinds?: readonly string[];
  /** The label registry as the session sees it (`FactLabels`): what the model may choose from, and whether it may add. */
  readonly labels?: unknown;
  /** Statements already kept: the prompt says not to repeat them, and a repeat in the answer is dropped. */
  readonly known?: readonly string[];
  /** The most of one known statement shown; the rest is marked as not shown (default `KNOWN_CHARS`). */
  readonly knownChars?: number;
  /** The most known statements shown; how many were left out is said (default `KNOWN_ITEMS`). */
  readonly knownItems?: number;
  readonly guidance?: string;
};

/**
 * The statements in `input` (text, messages or a context) worth keeping beyond it, each one of `kinds` and naming the
 * messages it came from. Finding none is an answer (an empty `items`). A kind outside `kinds`, or a message that is not
 * in the input, is a wrong answer: the model is asked once to correct it, then the call is an error.
 */
export async function factExtraction(
  address: string,
  input: AiOperationInput,
  options: FactExtractionOptions = {},
): Promise<AiFacts | AiCallError> {
  const parsed = options.labels === undefined || options.labels === null ? null : FactLabelsSchema.safeParse(options.labels);
  if (parsed !== null && !parsed.success) {
    return refused(AiErrorCode.InvalidRequest, "labels are the session's label registry: a mode and the kinds and tags it lists");
  }
  const labels = parsed === null ? null : parsed.data;
  const fromLabels = labels !== null && labels.kinds.length > 0 ? labels.kinds.map((label) => label.name) : null;
  const names = [...(options.kinds ?? fromLabels ?? DEFAULT_KINDS)];
  // a kind the model adds is allowed only where nothing closed the list: the registry's own, in mode `create`
  const newKinds = labels?.mode === MemoryLabelsMode.Create && options.kinds === undefined;
  const allowedTags = labels === null || labels.mode !== MemoryLabelsMode.Existing ? null : new Set(labels.tags.map((label) => label.name));
  const known = options.known ?? [];
  if (names.length === 0 || names.some((kind) => typeof kind !== "string" || !kind.trim()) || new Set(names).size !== names.length) {
    return refused(AiErrorCode.InvalidRequest, "kinds are one or more distinct, non-empty strings");
  }
  let messages;
  try {
    messages = messagesOf(input);
  } catch (error) {
    if (error instanceof AiOperationInputError) {
      return refused(AiErrorCode.InvalidRequest, error.message);
    }
    throw error;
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
  const who = callerOf([input], options.caller);
  const answered = await structured(
    address,
    `${labelsBlock(labels)}${knownBlock(known, { chars: options.knownChars ?? KNOWN_CHARS, items: options.knownItems ?? KNOWN_ITEMS }, options.redact)}` +
      `<conversation>\n${transcript(messages, readingOf(options))}\n</conversation>`,
    ItemsShape,
    {
      system,
      defaults: OPERATIONS["memory.extract"].defaults,
      client: options.client,
      check: (found) => {
        for (const item of found.facts) {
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
      caller: who,
      stop: options.stop,
      settings: options.settings,
    },
  );
  if (isAiCallError(answered)) {
    return answered;
  }
  // The model saw `known` redacted and repeats it so: a repeat is the redacted text, as well as the raw one.
  const seen = new Set<string>();
  for (const statement of known) {
    seen.add(normalStatement(statement));
    seen.add(normalStatement(options.redact ? options.redact(statement) : statement));
  }
  const kept: AiFact[] = [];
  for (const item of answered.value.facts) {
    const key = normalStatement(item.text);
    if (seen.has(key)) {
      // Said before, or twice in this answer: once is enough.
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
  return AiFactsSchema.parse({ items: kept, usage: answered.usage, address: answered.address, caller: who });
}
