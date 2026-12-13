import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { InMemoryCatalogue, isResolvedModel, resolveAddress } from "@agent-harness/core/models/Catalogue";
import { parseModelFiles } from "@agent-harness/core/models/File";
import { cardOf, documentsOf, endpointsOf, offeringOf, parseArguments, yamlOf } from "../../examples/ImportOpenRouter";

// The mapping is tested offline, against the real JSON of docs/specs/research/openrouter-model-card.md (tests/fixtures/openrouter/).
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "openrouter", name), "utf8"));

/** The two documents as our two files, with a provider row of a protocol, parsed by the real parser. */
function parsed(documents: ReturnType<typeof documentsOf>) {
  const providers = documents.providers as { providers: { id: string; models: unknown[] }[] };
  const row = providers.providers[0]!;
  const text = yamlOf({ providers: [{ id: "bedrock-eu", protocol: "bedrock_converse", connection: { region: "eu-west-1" }, models: row.models }] });
  return parseModelFiles({ text: yamlOf(documents.labs), source: "imported labs" }, { text, source: "imported providers" });
}

describe("the card", () => {
  test("a plain text model: modalities, window, ceiling, parameters, tokenizer, instruct type, no price", () => {
    const card = cardOf(fixture("model-llama-3.3-70b.json"));
    expect(card).toMatchObject({
      id: "llama-3.3-70b-instruct",
      name: "Meta: Llama 3.3 70B Instruct",
      context_length: 131072,
      architecture: { input_modalities: ["text"], output_modalities: ["text"], tokenizer: "Llama3", instruct_type: "llama3" },
    });
    expect(card["top_provider"]).toMatchObject({ is_moderated: expect.any(Boolean) });
    expect(card["supported_parameters"]).toContain("tools");
    // the model-level price is an aggregate of the endpoints: it is not a lab fact
    expect(card).not.toHaveProperty("pricing");
  });

  test("a multimodal model with reasoning: modalities in the standard order, the reasoning object as it is", () => {
    const card = cardOf(fixture("model-multimodal-overrides.json"));
    expect((card["architecture"] as { input_modalities: string[] }).input_modalities).toEqual(["text", "image", "file"]);
    expect(card["reasoning"]).toEqual({
      mandatory: true,
      default_enabled: true,
      supported_efforts: ["max", "xhigh", "high", "medium", "low"],
      default_effort: "medium",
    });
    expect(card["top_provider"]).toMatchObject({ max_completion_tokens: 128000 });
  });

  test("a model with an expiration date keeps it", () => {
    expect(cardOf(fixture("model-with-expiration.json"))["expiration_date"]).toBe("2026-12-03");
  });

  test("an embedding model keeps its typed descriptors, and says the dimensions are missing", () => {
    const model = fixture("embedding-titan-text-v1.json");
    const card = cardOf(model);
    const architecture = card["architecture"] as { input_modalities: unknown[]; output_modalities: unknown[] };
    expect(architecture.input_modalities).toEqual([
      { type: "text", supported_inputs: { max_context_length: { value: 8192, unit: "token" } } },
    ]);
    expect(architecture.output_modalities).toEqual([
      { type: "embeddings", supported_parameters: { encoding_format: { type: "enum", values: ["float", "base64"] } } },
    ]);
    const documents = documentsOf({ model, endpoint: { pricing: { prompt: "0.0000001", completion: "0" } } });
    expect(documents.notes.join(" ")).toContain("no vector dimensions");
  });
});

describe("the offering", () => {
  test("an endpoint: its own window, ceiling, parameters, price, quantization and tag; a zero discount left out", () => {
    const endpoint = endpointsOf(fixture("endpoints-llama-3.3-70b.json"))[0];
    const offering = offeringOf(endpoint, { id: "meta-llama/llama-3.3-70b-instruct", labModel: "meta-llama/llama-3.3-70b-instruct", key: "llama33" });
    expect(offering).toMatchObject({
      id: "meta-llama/llama-3.3-70b-instruct",
      lab_model: "meta-llama/llama-3.3-70b-instruct",
      key: "llama33",
      context_length: 131072,
      max_completion_tokens: 16384,
      pricing: { prompt: "0.0000001", completion: "0.00000032" },
      quantization: "fp8",
      provider_name: "DeepInfra",
      tag: "deepinfra/turbo",
    });
    expect(offering).not.toHaveProperty("discount");
    expect(offering).not.toHaveProperty("service_tier");
    expect(offering).not.toHaveProperty("max_prompt_tokens");
  });

  test("a priority endpoint with pricing overrides: tier, prompt cap, overrides kept as they are", () => {
    const endpoint = endpointsOf(fixture("endpoint-priority-discount-overrides.json"))[0];
    const offering = offeringOf(endpoint, { id: "x/y", labModel: "x/y" });
    expect(offering).toMatchObject({
      service_tier: "priority",
      max_prompt_tokens: 922000,
      pricing: { prompt: "0.000016", overrides: [{ min_prompt_tokens: 272000, prompt: "0.000032", completion: "0.00012" }] },
    });
  });

  test("a non-zero discount is carried beside the pricing, not inside it", () => {
    const offering = offeringOf({ pricing: { prompt: "0.000001", completion: "0.000002", discount: 0.25 } }, { id: "a/b", labModel: "a/b" });
    expect(offering["discount"]).toBe(0.25);
    expect(offering["pricing"]).toEqual({ prompt: "0.000001", completion: "0.000002" });
  });

  test("the response may be wrapped in `data`", () => {
    const wrapped = { data: fixture("endpoints-llama-3.3-70b.json") };
    expect(endpointsOf(wrapped).length).toBe(endpointsOf(fixture("endpoints-llama-3.3-70b.json")).length);
  });
});

describe("the output is the shape of our two files", () => {
  test("a card and an offering import into files our parser accepts and resolves, with the endpoint price", async () => {
    const model = fixture("model-multimodal-overrides.json");
    const endpoint = endpointsOf(fixture("endpoint-priority-discount-overrides.json"))[0];
    const documents = documentsOf({ model, endpoint, provider: "bedrock-eu" });
    expect(documents.notes).toEqual([]);
    const files = parsed(documents);
    expect(files.warnings).toEqual([]);
    const catalogue = new InMemoryCatalogue({
      providers: files.providers,
      providerModels: files.providerModels,
      labs: files.labs,
      labModels: files.labModels,
    });
    const resolved = await resolveAddress(catalogue, "bedrock-eu:openai/gpt-6.2-astra-pro");
    expect(isResolvedModel(resolved)).toBe(true);
    if (isResolvedModel(resolved)) {
      expect(resolved.capabilities.input.maxTokens).toBe(1_050_000);
      expect(resolved.capabilities.input.reasoning.supportedEfforts.has("max")).toBe(true);
      expect(resolved.pricing?.prompt).toBe("0.000016");
      expect(resolved.pricing?.overrides[0]?.minPromptTokens).toBe(272000);
    }
  });

  test("the lab is the author, or the one given; the lab name is what precedes the colon", () => {
    const model = fixture("model-llama-3.3-70b.json");
    const endpoint = endpointsOf(fixture("endpoints-llama-3.3-70b.json"))[0];
    const documents = documentsOf({ model, endpoint, lab: "meta" });
    expect(documents.labs).toMatchObject({ labs: [{ id: "meta", name: "Meta" }] });
    expect(documents.providers).toMatchObject({ providers: [{ id: "PROVIDER", models: [{ lab_model: "meta/llama-3.3-70b-instruct" }] }] });
  });
});

describe("the command line", () => {
  test("a model id, and the flags it knows", () => {
    expect(parseArguments(["meta-llama/llama-3.3-70b-instruct", "--provider", "bedrock-eu", "--lab", "meta"])).toEqual({
      id: "meta-llama/llama-3.3-70b-instruct",
      provider: "bedrock-eu",
      lab: "meta",
    });
  });

  test("anything else is refused before a request is made: an id that is not author/slug, an unknown flag, no id", () => {
    expect(() => parseArguments(["../etc/passwd"])).toThrow(/not an OpenRouter model id/);
    expect(() => parseArguments(["a/b", "--key", "x"])).toThrow(/usage/);
    expect(() => parseArguments([])).toThrow(/usage/);
    expect(() => parseArguments(["a/b", "--provider"])).toThrow(/needs a value/);
  });
});
