import { expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { zApiError, zChatRequest, zChatResult, zChatStreamChunk } from "@agent-harness/openrouter";
import { assembleChunks } from "@agent-harness/core/converters/ChunkAssembler";
import type { ChatRequest, ChatResult, ChatStreamChunk, ConverterCapabilities, ModelRef, ProviderConverter } from "@agent-harness/core/converters/Converter";
import { Disposition, applyPolicy } from "@agent-harness/core/converters/Policy";
import type { Param } from "@agent-harness/core/converters/Policy";



const ROOT = join(import.meta.dir);

export const FixtureFile = {
  RequestOpenRouter: "request.openrouter.json",
  RequestProvider: "request.provider.json",
  Report: "report.json",
  ResponseProvider: "response.provider.json",
  ResultOpenRouter: "result.openrouter.json",
  ChunksOpenRouter: "chunks.openrouter.ndjson",
} as const;

export function fixtureCases(provider: string): string[] {
  const dir = join(ROOT, provider, "fixtures");
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : [];
}

export function hasFixture(provider: string, name: string, file: string): boolean {
  return existsSync(join(ROOT, provider, "fixtures", name, file));
}

export function readFixture<T = unknown>(provider: string, name: string, file: string): T {
  const text = readFileSync(join(ROOT, provider, "fixtures", name, file), "utf8");
  if (file.endsWith(".ndjson")) {
    return text.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line)) as T;
  }
  return (file.endsWith(".json") ? JSON.parse(text) : text) as T;
}


function expectValid(schema: { safeParse(value: unknown): { success: boolean; error?: { message: string } } }, value: unknown, what: string): void {
  const parsed = schema.safeParse(value);
  expect(parsed.success, `${what} is valid: ${parsed.success ? "" : parsed.error?.message}`).toBe(true);
}

export const expectValidRequest = (value: unknown): void => expectValid(zChatRequest, value, "the chat request");
export const expectValidResult = (value: unknown): void => expectValid(zChatResult, value, "the chat result");
export const expectValidChunk = (value: unknown): void => expectValid(zChatStreamChunk, value, "the stream chunk");
export const expectValidError = (value: unknown): void => expectValid(zApiError, value, "the error body");


export type PolicyCase = {
  readonly name: string;
  readonly request: ChatRequest;
  readonly requireParameters: boolean;
  readonly field: string;
  readonly expected: Disposition;
};

export function dispositionFor(request: ChatRequest, caps: ConverterCapabilities, requireParameters: boolean, field: string): Disposition | "absent" {
  const outcome = applyPolicy(request, caps, { requireParameters });
  if (!outcome.ok) {
    return Disposition.Refuse;
  }
  return outcome.value.decisions.find((decision) => decision.field === field)?.disposition ?? "absent";
}

export function agreementProblems<Req, Res, Ev, Err>(
  converter: ProviderConverter<Req, Res, Ev, Err>,
  model: ModelRef,
  probes: readonly { readonly param: Param; readonly request: ChatRequest }[],
  context: Parameters<ProviderConverter<Req, Res, Ev, Err>["toProviderRequest"]>[1],
): string[] {
  const caps = converter.capabilities(model);
  const problems: string[] = [];
  for (const { param, request } of probes) {
    const listed = caps.supportedParameters.has(param);
    const converted = converter.toProviderRequest(request, context);
    const dropped = converted.ok && converted.value.report.dropped.some((entry) => entry.field === param);
    if (listed && (dropped || !converted.ok)) {
      problems.push(`${param} is listed but ${converted.ok ? "dropped" : "refused"}`);
    }
    if (!listed && converted.ok && !dropped && !converted.value.report.emulated.some((entry) => entry.field === param)) {
      problems.push(`${param} is not listed but was passed`);
    }
  }
  return problems;
}


export function expectUsageArithmetic(usage: NonNullable<ChatResult["usage"]>): void {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const written = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  expect(usage.prompt_tokens).toBeGreaterThanOrEqual(cached + written);
  expect(usage.total_tokens).toBe(usage.prompt_tokens + usage.completion_tokens);
  expect(usage.completion_tokens).toBeGreaterThanOrEqual(usage.completion_tokens_details?.reasoning_tokens ?? 0);
}

export function expectStreamEqualsResult(chunks: readonly ChatStreamChunk[], result: ChatResult): void {
  const assembled = assembleChunks(chunks);
  expect(assembled.choices.map((choice) => ({ finish: choice.finish_reason, message: choice.message }))).toEqual(
    result.choices.map((choice) => ({ finish: choice.finish_reason, message: choice.message })),
  );
  expect(assembled.usage).toEqual(result.usage);
}

export function expectToolCallIdsPair(request: ChatRequest): void {
  const open = new Set<string>();
  for (const message of request.messages) {
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) {
        expect(open.has(call.id), `tool call id ${call.id} is unique`).toBe(false);
        open.add(call.id);
      }
    } else if (message.role === "tool") {
      expect(open.delete(message.tool_call_id), `tool message ${message.tool_call_id} answers an open call`).toBe(true);
    }
  }
}
