import type { ContentPart, GenerationRequest, Message, ModelRef } from "@snappylagoon/ai/contracts";
import { z } from "zod";

import { ChatPartType, ChatRole, fail, ok } from "../../converters/Converter";
import type { ChatRequest, ConversionRefusal, Result } from "../../converters/Converter";

const text = z.strictObject({ type: z.literal(ChatPartType.Text), text: z.string() });
const content = z.union([z.string(), z.array(text)]);
// The public provider preserves user image URLs; image detail has no shared slot.
const image = z.strictObject({ type: z.literal(ChatPartType.Image), image_url: z.strictObject({ url: z.string() }) });
const userContent = z.union([z.string(), z.array(z.union([text, image]))]);
const named = { name: z.string().optional() };
const call = z.strictObject({ type: z.literal("function"), id: z.string().min(1), function: z.strictObject({ name: z.string().min(1), arguments: z.string() }) });
const messages = z.array(z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal(ChatRole.System), content, ...named }),
  z.strictObject({ role: z.literal(ChatRole.Developer), content, ...named }),
  z.strictObject({ role: z.literal(ChatRole.User), content: userContent, ...named }),
  z.strictObject({ role: z.literal(ChatRole.Assistant), content: content.nullish(), tool_calls: z.array(call).optional(), ...named }),
  z.strictObject({ role: z.literal(ChatRole.Tool), content: z.string(), tool_call_id: z.string().min(1) }),
])).min(1);
const tool = z.strictObject({ type: z.literal("function"), function: z.strictObject({
  name: z.string().min(1), description: z.string().optional(), parameters: z.record(z.string(), z.json()),
}) });
const toolChoice = z.union([z.enum(["auto", "none", "required"]), z.strictObject({ type: z.literal("function"), function: z.strictObject({ name: z.string().min(1) }) })]);
const output = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text") }),
  z.strictObject({ type: z.literal("json_object") }),
  z.strictObject({ type: z.literal("json_schema"), json_schema: z.strictObject({ name: z.string(), strict: z.literal(true), schema: z.record(z.string(), z.json()) }) }),
]);
// Strict nested schemas reject unsupported fields before any provider I/O.
const supported = z.strictObject({
  model: z.string().min(1).optional(), messages,
  tools: z.array(tool).optional(), tool_choice: toolChoice.optional(),
  temperature: z.number().optional(), max_completion_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).optional(), response_format: output.optional(),
  stream: z.boolean().optional(), stream_options: z.strictObject({ include_usage: z.literal(true) }).optional(),
});

export function toSharedAiRequest(request: ChatRequest, model: ModelRef): Result<GenerationRequest, ConversionRefusal> {
  const parsed = supported.safeParse(request);
  if (!parsed.success) return fail({ field: parsed.error.issues[0]?.path.join(".") || "request", message: "field or value is outside the shared AI adapter's supported subset" });
  const row = parsed.data;
  if (row.model !== undefined && row.model !== model.id) return fail({ field: "model", message: "request model differs from its resolved route" });
  const mapped: Message[] = row.messages.map(message => {
    if (message.role === ChatRole.Tool) return { role: message.role, content: [{ type: "tool_result", id: message.tool_call_id, content: message.content }] };
    const base = { role: message.role, ...(message.name === undefined ? {} : { name: message.name }) };
    if (typeof message.content === "string" && !("tool_calls" in message && message.tool_calls?.length)) return { ...base, content: message.content };
    const parts: ContentPart[] = typeof message.content === "string" ? [{ type: "text", text: message.content }]
      : (message.content ?? []).map((part): ContentPart => part.type === ChatPartType.Text
        ? { type: "text", text: part.text }
        : { type: "media", mediaType: "image/*", url: part.image_url.url });
    if ("tool_calls" in message) for (const call of message.tool_calls ?? []) parts.push({ type: "tool_call", id: call.id, name: call.function.name, arguments: call.function.arguments });
    return { ...base, content: parts };
  });
  const format = row.response_format;
  return ok({
    model, messages: mapped,
    ...(row.tools === undefined ? {} : { tools: row.tools.map(tool => tool.function) }),
    ...(row.tool_choice === undefined ? {} : { toolChoice: typeof row.tool_choice === "string" ? row.tool_choice : row.tool_choice.function }),
    ...(row.temperature === undefined ? {} : { temperature: row.temperature }),
    ...(row.max_completion_tokens === undefined ? {} : { maxOutputTokens: row.max_completion_tokens }),
    ...(row.stop === undefined ? {} : { stop: typeof row.stop === "string" ? [row.stop] : row.stop }),
    ...(format === undefined ? {} : { output: format.type === "text" ? { type: "text" as const }
      : format.type === "json_object" ? { type: "json" as const }
      : { type: "json" as const, name: format.json_schema.name, schema: format.json_schema.schema } }),
  });
}
