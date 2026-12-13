import { describe, expect, test } from "bun:test";

import { ConverterProtocol, converterFor, routeOf } from "@agent-harness/core/converters/Registry";
import type { AiResolvedModel } from "@agent-harness/core/models/Cards";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";

const provider = (protocol: string) => AiProviderSchema.parse({ id: "p", protocol, connection: {} });

describe("a provider's protocol names its converter", () => {
  test.each(Object.values(ConverterProtocol))("%s", (protocol) => {
    expect(converterFor(provider(protocol)).id).toBe(protocol);
  });

  test("an unknown protocol is a configuration error that names the known ones", () => {
    expect(() => converterFor(provider("carrier_pigeon"))).toThrow(/no converter for protocol 'carrier_pigeon'; known: \[.*'bedrock_converse'/);
  });
});

describe("a resolved link names the model the converter talks to", () => {
  test("the provider's wire id, under the provider's protocol", () => {
    const resolved = { provider: provider(ConverterProtocol.BedrockConverse), model: { providerId: "p", id: "eu.anthropic.claude-sonnet-4-6" } } as unknown as AiResolvedModel;
    expect(routeOf(resolved)).toMatchObject({ model: { provider: "bedrock_converse", id: "eu.anthropic.claude-sonnet-4-6" }, converter: { id: "bedrock_converse" } });
  });
});
