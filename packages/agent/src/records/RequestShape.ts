import { z } from "zod";

import type { ModelInput } from "./ModelInput";

const count = z.number().int().min(0);

/**
 * The outline of a model request, kept on `model.failed` and `model.retrying` so a refused request can be diagnosed without its content:
 * how many messages and blocks of each kind, how large they are, where the reasoning blocks and cache points sit, and the settings.
 * It never holds text, tool input or tool output.
 */
export const RequestShapeSchema = z
  .strictObject({
    messages: count,
    roles: z.record(z.string(), count),
    blocks: z.record(z.string(), count),
    /** Characters of the messages as JSON (the system part and the tool declarations are counted apart). */
    chars: count,
    systemChars: count,
    tools: count,
    cachePoints: count,
    /** Every reasoning block of the history: its message, its visible text and its signature, in characters. */
    reasoning: z
      .array(
        z.strictObject({
          message: count,
          textChars: count,
          signatureChars: count.nullable(),
          redacted: z.boolean(),
        }),
      )
      .readonly(),
    /** The five largest blocks: message index, kind and size in characters. */
    largest: z.array(z.strictObject({ message: count, kind: z.string(), chars: count })).readonly(),
    settings: z.strictObject({
      reasoning: z.string().nullable(),
      reasoningBudgetTokens: count.nullable(),
      maxOutputTokens: count.nullable(),
    }),
  })
  .readonly();
export type RequestShape = z.infer<typeof RequestShapeSchema>;

const LARGEST = 5;

function bump(table: Record<string, number>, key: string): void {
  table[key] = (table[key] ?? 0) + 1;
}

export function requestShape(request: ModelInput): RequestShape {
  const roles: Record<string, number> = {};
  const blocks: Record<string, number> = {};
  const reasoning: { message: number; textChars: number; signatureChars: number | null; redacted: boolean }[] = [];
  const sizes: { message: number; kind: string; chars: number }[] = [];
  let chars = 0;
  let cachePoints = 0;
  request.messages.forEach((message, index) => {
    bump(roles, message.role.value);
    for (const part of message.content) {
      bump(blocks, part.kind);
      const size = JSON.stringify(part).length;
      chars += size;
      sizes.push({ message: index, kind: part.kind, chars: size });
      if (part.kind === "cache_point") {
        cachePoints++;
      }
      if (part.kind === "reasoning") {
        reasoning.push({
          message: index,
          textChars: part.text.length,
          signatureChars: part.signature === null ? null : part.signature.length,
          redacted: part.redactedData !== null,
        });
      }
    }
  });
  const text = request.settings.kind === "text" ? request.settings : null;
  return {
    messages: request.messages.length,
    roles,
    blocks,
    chars,
    systemChars: request.system === null ? 0 : JSON.stringify(request.system.content).length,
    tools: request.tools.length,
    cachePoints: cachePoints + (request.systemCachePoint === undefined ? 0 : 1) + (request.toolsCachePoint === undefined ? 0 : 1),
    reasoning,
    largest: sizes.sort((a, b) => b.chars - a.chars).slice(0, LARGEST),
    settings: {
      reasoning: text?.reasoning === undefined ? null : String(text.reasoning),
      reasoningBudgetTokens: text?.reasoningBudgetTokens ?? null,
      maxOutputTokens: text?.maxOutputTokens ?? null,
    },
  };
}
