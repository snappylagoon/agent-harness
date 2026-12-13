import { z } from "zod";
import { OpenAiDialect } from "@agent-harness/core";

/**
 * The `connection` of an HTTP provider row, in the wire's snake_case. The key itself is never here: it is the row's `credential_ref`
 * (a `secret:<scheme>:<path>` reference), resolved by the binding at each call.
 */
const common = {
  base_url: z.url().optional(),
  /** Seconds the server may be silent before the call is given up. */
  read_timeout: z.number().positive().optional(),
  attempts: z.number().int().min(1).optional(),
  /** Headers every request carries. */
  headers: z.record(z.string(), z.string()).optional(),
};

/** OpenAI and every server that copies its shape. `max_tokens_field` is what the server calls the output cap. */
export const OpenAiConnectionSchema = z.strictObject({ ...common, max_tokens_field: z.enum(["max_tokens", "max_completion_tokens"]).optional(), dialect: z.enum(OpenAiDialect).optional() });
export type OpenAiConnection = z.infer<typeof OpenAiConnectionSchema>;

/** OpenRouter; `referer` and `title` are its optional attribution headers. */
export const OpenRouterConnectionSchema = z.strictObject({ ...common, referer: z.string().nullable().optional(), title: z.string().nullable().optional() });
export type OpenRouterConnection = z.infer<typeof OpenRouterConnectionSchema>;

export const AnthropicConnectionSchema = z.strictObject(common);
export type AnthropicConnection = z.infer<typeof AnthropicConnectionSchema>;

export const GoogleConnectionSchema = z.strictObject(common);
export type GoogleConnection = z.infer<typeof GoogleConnectionSchema>;
