/** What a host hands a binding beside the provider row: the secrets resolver, a `fetch`, a clock, a media resolver. Every field is for a test or a host with its own. */

import type { Clock } from "../../Clock";
import type { MediaResolver } from "../../converters/Converter";
import type { LocalTranscriber } from "../../LocalTranscriber";
import { AiProviderModelSchema } from "../../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../../models/Catalogue";
import type { DiscoveredModelCache } from "../anthropic/Binding";
import { keySourceOf } from "../Credentials";
import type { SecretResolver } from "../Credentials";
import type { FetchFunction, HttpBindingOptions } from "./HttpBinding";

export type BindingDeps = {
  readonly resolveSecret?: SecretResolver;
  readonly fetch?: FetchFunction;
  readonly clock?: Clock;
  readonly media?: MediaResolver;
  /** The host's local speech-to-text engine, for the `transcribe_cpp` binding. A function finds it when a call needs it. */
  readonly localTranscriber?: LocalTranscriber | (() => LocalTranscriber | undefined);
  /** Optional persistent cache for discovered models (used by Anthropic-compatible gateways). */
  readonly modelsCache?: DiscoveredModelCache;
};

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** `connection.headers` as strings. */
function headersOf(connection: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(Object.entries(record(connection["headers"])).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/** The transport options every HTTP provider row says the same way: `base_url`, `read_timeout`, `attempts`, `headers` and the `credentialRef`. */
export function httpOptionsOf(provider: AiProvider, defaultBaseUrl: string, deps: BindingDeps = {}): HttpBindingOptions {
  const connection = provider.connection;
  const key = keySourceOf(provider.credentialRef, deps.resolveSecret);
  return {
    baseUrl: String(connection["base_url"] || defaultBaseUrl),
    readTimeout: Number(connection["read_timeout"] ?? 300),
    attempts: Number(connection["attempts"] ?? 3),
    headers: headersOf(connection),
    ...(key === undefined ? {} : { apiKey: key }),
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.media === undefined ? {} : { media: deps.media }),
  };
}

/** One listed model, keeping independently advertised token limits. Invalid or absent limits stay unknown. */
export function listedModel(
  provider: AiProvider,
  id: string,
  name: string | undefined,
  contextTokens: number | undefined,
  outputTokens?: number,
  promptTokens?: number,
): AiProviderModel {
  const positiveInt = (value: number | undefined): number | undefined =>
    value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  return AiProviderModelSchema.parse({
    providerId: provider.id,
    id,
    ...(name === undefined || name === "" ? {} : { providerName: name }),
    maxPromptTokens: positiveInt(promptTokens),
    settings: {
      input: { maxTokens: positiveInt(contextTokens) },
      output: { maxTokens: positiveInt(outputTokens) },
    },
  });
}

export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return record(value);
}

export function asList(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value) ? value.map(record) : [];
}
