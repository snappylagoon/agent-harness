import { z } from "zod";
import { AnthropicAuth, OpenAiDialect } from "@agent-harness/plugin-sdk";

const common = {
  base_url: z.url().optional(),
  read_timeout: z.number().positive().optional(),
  attempts: z.number().int().min(1).optional(),
  headers: z.record(z.string(), z.string()).optional(),
};

export const OpenAiConnectionSchema = z.strictObject({ ...common, max_tokens_field: z.enum(["max_tokens", "max_completion_tokens"]).optional(), dialect: z.enum(OpenAiDialect).optional() });
export type OpenAiConnection = z.infer<typeof OpenAiConnectionSchema>;

export const OpenRouterConnectionSchema = z.strictObject({ ...common, referer: z.string().nullable().optional(), title: z.string().nullable().optional() });
export type OpenRouterConnection = z.infer<typeof OpenRouterConnectionSchema>;

export const AnthropicConnectionSchema = z.strictObject({ ...common, auth: z.enum(AnthropicAuth).optional() });
export type AnthropicConnection = z.infer<typeof AnthropicConnectionSchema>;

export const GoogleConnectionSchema = z.strictObject(common);
export type GoogleConnection = z.infer<typeof GoogleConnectionSchema>;
