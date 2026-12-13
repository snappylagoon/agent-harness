import { describe, expect, test } from "bun:test";

import { generated, readSpec, schemaOf } from "./Support";

// Every example the spec carries must parse with the generated schema, except the ones OpenRouter published wrong. The list
// of those is exact: fix one (a new spec, a regeneration) and the test says to remove it, so the list only shrinks.

/** Examples known to fail: the spec's example misses fields its own schema requires. */
const KNOWN_BAD: Readonly<Record<string, string>> = {
  "schema ListEndpointsResponse": "the schema example misses required endpoint fields",
  "get /models/{author}/{slug}/endpoints 200 example": "the response example misses required endpoint fields",
  "get /embeddings/models 200 example": "the example misses required model fields",
  "get /rerank/models 200 example": "the example misses required model fields",
  "get /models 200 example": "the example misses required model fields",
  "get /models/user 200 example": "the example misses required model fields",
  "get /generation 200 example": "the example misses required generation fields",
};

type Case = { label: string; schema: string; value: unknown };

const upper = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

function collectCases(spec: Record<string, any>): Case[] {
  const cases: Case[] = [];
  for (const [name, schema] of Object.entries<any>(spec.components.schemas)) {
    if (schema.example !== undefined) cases.push({ label: `schema ${name}`, schema: name, value: schema.example });
    (schema.examples ?? []).forEach((value: unknown, index: number) => cases.push({ label: `schema ${name} examples[${index}]`, schema: name, value }));
  }
  for (const [path, item] of Object.entries<any>(spec.paths)) {
    for (const [method, op] of Object.entries<any>(item)) {
      if (!op?.operationId) continue;
      const id = upper(op.operationId);
      const parts: [string, any, string][] = [
        ["request", op.requestBody?.content?.["application/json"], `${id}Body`],
        ["200", op.responses?.["200"]?.content?.["application/json"], `${id}Response`],
      ];
      for (const [part, media, schema] of parts) {
        if (!media) continue;
        const label = `${method} ${path} ${part}`;
        const single = media.example ?? media.schema?.example;
        if (single !== undefined) cases.push({ label: `${label} example`, schema, value: single });
        for (const [key, entry] of Object.entries<any>(media.examples ?? {})) cases.push({ label: `${label} examples.${key}`, schema, value: entry.value });
      }
    }
  }
  return cases;
}

const cases = collectCases(readSpec());

describe("the spec examples parse with the generated schemas", () => {
  test("it finds examples to check", () => {
    expect(cases.length).toBeGreaterThan(300);
  });

  test("the failing examples are exactly the known bad ones", () => {
    const failing = cases.filter(({ schema, value }) => !(schemaOf(schema)?.safeParse(value).success ?? false)).map(({ label }) => label);
    expect(failing.sort()).toEqual(Object.keys(KNOWN_BAD).sort());
  });
});

const at = (name: string) => schemaOf(name)!;

describe("the post-processing of the generated schemas", () => {
  test.each([
    ["an unknown enum value parses on a response schema", () => at("ServiceTier").safeParse("turbo").success, true],
    ["a bad role is rejected on the chat request", () => at("ChatRequest").safeParse({ model: "m", messages: [{ role: "robot", content: "hi" }] }).success, false],
  ])("%s", (_title, run, expected) => {
    expect(run()).toBe(expected);
  });

  test.each([["background"], ["max_output_tokens"]])("a nullable response field accepts null: %s", (field) => {
    expect(at("BaseResponsesResult").shape![field]!.safeParse(null).success).toBe(true);
  });

  test("a request schema is closed and a response schema strips an unknown key", () => {
    expect(at("ProviderPreferences").safeParse({ unknown_key: 1 }).success).toBe(false);
    const result = at("ChatResult").safeParse({ id: "x", choices: [], created: 1, model: "m", object: "chat.completion", system_fingerprint: "fp", unknown_key: 1 });
    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("unknown_key");
  });

  test("the stream parser flags an unknown type and a known type with a bad body", () => {
    const parse = generated.parseStreamEvent as (value: unknown) => { kind: string; type?: string };
    expect(parse({ type: "response.brand_new_event", sequence_number: 1 })).toMatchObject({ kind: "unknown_type", type: "response.brand_new_event" });
    expect(parse({ type: "response.created" })).toMatchObject({ kind: "invalid", type: "response.created" });
  });
});
