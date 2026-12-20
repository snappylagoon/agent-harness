
import type { Clock } from "../../Clock";
import type { MediaResolver } from "../../converters/Converter";
import type { LocalTranscriber } from "../../LocalTranscriber";
import { AiProviderModelSchema } from "../../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../../models/Catalogue";
import { keySourceOf } from "../Credentials";
import type { SecretResolver } from "../Credentials";
import type { FetchFunction, HttpBindingOptions } from "./HttpBinding";

export type BindingDeps = {
  readonly resolveSecret?: SecretResolver;
  readonly fetch?: FetchFunction;
  readonly clock?: Clock;
  readonly media?: MediaResolver;
  readonly localTranscriber?: LocalTranscriber | (() => LocalTranscriber | undefined);
};

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function headersOf(connection: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(Object.entries(record(connection["headers"])).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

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

export function listedModel(provider: AiProvider, id: string, name: string | undefined, contextTokens: number | undefined): AiProviderModel {
  return AiProviderModelSchema.parse({
    providerId: provider.id,
    id,
    ...(name === undefined || name === "" ? {} : { providerName: name }),
    ...(contextTokens === undefined || !Number.isInteger(contextTokens) || contextTokens <= 0 ? {} : { settings: { input: { maxTokens: contextTokens } } }),
  });
}

export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return record(value);
}

export function asList(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value) ? value.map(record) : [];
}
