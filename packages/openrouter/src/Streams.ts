// Parsing of streamed events by their `type` discriminator.
//
// StreamEvents is a union of 57 intersections (`z.object({type}).and(member)`); parsing a value as
// that union tries up to 57 branches and reports every failure. Here a Map from the `type` literal
// to the matching branch is built once from the generated union, so one lookup picks the branch and
// an unknown type is a result, not an exception. The Map is derived from the generated schemas, not
// written by hand: a spec update that adds an event type is picked up by regenerating.
//
// NOT in this module: the SSE framing (`data:` lines, the `event:` field of Messages) and the
// `[DONE]` sentinel of Chat Completions. That is hand-written transport code for a later step.
//
// ChatStreamChunk has no `type` field (chunks are told apart by `object: "chat.completion.chunk"`),
// so parseChatStreamChunk is a plain safeParse with the same result shape.
import * as z from "zod";

import { zChatStreamChunk, zMessagesStreamEvents, zStreamEvents } from "./generated/zod.gen.ts";

export type StreamEvent = z.output<typeof zStreamEvents>;
export type MessagesStreamEvent = z.output<typeof zMessagesStreamEvents>;
export type ChatStreamChunk = z.output<typeof zChatStreamChunk>;

export type StreamParseResult<T> =
  | { kind: "event"; type: string | undefined; event: T }
  | { kind: "unknown_type"; type: string | undefined; raw: unknown }
  | { kind: "invalid"; type: string | undefined; issues: z.core.$ZodIssue[]; raw: unknown };

type AnySchema = z.ZodType;
type Def = { type: string; left?: AnySchema; right?: AnySchema };

function defOf(schema: AnySchema): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def;
}

/** The `type` literal a union branch is for: `z.object({type: z.literal(x)})` itself or either side of an intersection. */
function literalOf(schema: AnySchema): string | undefined {
  const def = defOf(schema);
  if (def.type === "intersection") {
    return (def.left && literalOf(def.left)) ?? (def.right && literalOf(def.right));
  }
  if (def.type === "object") {
    const field = (schema as unknown as { shape: Record<string, AnySchema> }).shape.type;
    if (field === undefined) return undefined;
    const values = (defOf(field) as unknown as { values?: unknown[] }).values;
    return values?.length === 1 && typeof values[0] === "string" ? values[0] : undefined;
  }
  return undefined;
}

function byType(union: AnySchema): Map<string, AnySchema> {
  const options = (union as unknown as { options: AnySchema[] }).options;
  const map = new Map<string, AnySchema>();
  for (const option of options) {
    const literal = literalOf(option);
    if (literal === undefined) throw new Error("a stream union branch has no `type` literal");
    map.set(literal, option);
  }
  if (map.size !== options.length) throw new Error("two stream union branches share a `type` literal");
  return map;
}

/** type literal -> the branch schema, built once from the generated unions. */
export const streamEventSchemas: ReadonlyMap<string, AnySchema> = byType(zStreamEvents);
export const messagesStreamEventSchemas: ReadonlyMap<string, AnySchema> = byType(zMessagesStreamEvents);

function parseByType<T>(table: ReadonlyMap<string, AnySchema>, value: unknown): StreamParseResult<T> {
  const type = typeof value === "object" && value !== null ? (value as { type?: unknown }).type : undefined;
  const name = typeof type === "string" ? type : undefined;
  const schema = name === undefined ? undefined : table.get(name);
  if (schema === undefined) return { kind: "unknown_type", type: name, raw: value };
  const parsed = schema.safeParse(value);
  if (parsed.success) return { kind: "event", type: name, event: parsed.data as T };
  return { kind: "invalid", type: name, issues: parsed.error.issues, raw: value };
}

/** Parses one Responses API stream event (the JSON after `data:`). Never throws. */
export function parseStreamEvent(value: unknown): StreamParseResult<StreamEvent> {
  return parseByType<StreamEvent>(streamEventSchemas, value);
}

/** Parses one Messages API stream event. Never throws. */
export function parseMessagesStreamEvent(value: unknown): StreamParseResult<MessagesStreamEvent> {
  return parseByType<MessagesStreamEvent>(messagesStreamEventSchemas, value);
}

/** Parses one Chat Completions stream chunk (no discriminator). Never throws. */
export function parseChatStreamChunk(value: unknown): StreamParseResult<ChatStreamChunk> {
  const parsed = zChatStreamChunk.safeParse(value);
  if (parsed.success) return { kind: "event", type: undefined, event: parsed.data };
  return { kind: "invalid", type: undefined, issues: parsed.error.issues, raw: value };
}
