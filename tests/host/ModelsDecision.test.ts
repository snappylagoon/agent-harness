import { describe, expect, test } from "bun:test";
import { offeringOf } from "@agent-harness/host/methods/Models";

// `models.list` and `models.get` report `decision` per offering, taken from core's `decisionEligibility` (never recomputed in the host).

const caps = (output: string[], parameters: string[]) => ({
  input: { modalities: new Set(["text"]), maxTokens: 1000, parameters: new Set(parameters) },
  output: { modalities: new Set(output), maxTokens: 500 },
});
const resolved = (capabilities: unknown) =>
  ({ model: { providerId: "p", id: "m", enabled: true }, capabilities, defaults: {}, pricing: undefined, discount: undefined, deprecated: false }) as never;

describe("the decision field of an offering", () => {
  test.each([
    ["decisions output", caps(["decisions"], []), "native"],
    ["text with structured outputs", caps(["text"], ["structured_outputs"]), "structured"],
    ["text without structured outputs", caps(["text"], ["temperature"]), "plain"],
    ["embeddings only", caps(["embeddings"], []), "none"],
    ["image only", caps(["image"], []), "none"],
  ])("%s", (_name, capabilities, expected) => {
    expect(offeringOf(resolved(capabilities), undefined).decision).toBe(expected as never);
  });
});
