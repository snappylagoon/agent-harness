import { describe, expect, test } from "bun:test";

import { ChatPartType, StructuredOutputs } from "@agent-harness/core/converters/Converter";
import type { ChatRequest, ConverterCapabilities } from "@agent-harness/core/converters/Converter";
import { Disposition, Param, unsupportedOf } from "@agent-harness/core/converters/Policy";

import { dispositionFor } from "./Support";

const user = { role: "user", content: "hi" } as const;
const tool = { type: "function", function: { name: "f", parameters: { type: "object" } } } as const;
const base = (extra: Partial<ChatRequest> = {}): ChatRequest => ({ messages: [user], ...extra }) as ChatRequest;

const caps = (supported: string[], detail: ConverterCapabilities["detail"] = {}): ConverterCapabilities => ({ supportedParameters: new Set(supported), detail });
const TEXT_ONLY = caps([Param.Temperature, Param.Tools, Param.ToolChoice]);
const FULL = caps(
  [Param.Temperature, Param.Seed, Param.Tools, Param.ToolChoice, Param.Reasoning, Param.Logprobs, Param.ResponseFormat, Param.StructuredOutputs],
  { structuredOutputs: StructuredOutputs.Native, reasoning: { efforts: new Set(["low", "high"]), budget: true, canDisable: true, alwaysOn: false }, inputParts: new Set([ChatPartType.Text, ChatPartType.Image]) },
);
const TOOL_EMULATION = caps([Param.Tools, Param.ToolChoice], { structuredOutputs: StructuredOutputs.Tool });

type Row = [name: string, caps: ConverterCapabilities, request: ChatRequest, field: string, relaxed: Disposition, strict: Disposition];

// field x provider.require_parameters -> disposition (the first column is false, the second true)
const ROWS: Row[] = [
  ["a supported hint passes", FULL, base({ seed: 1 }), Param.Seed, Disposition.Pass, Disposition.Pass],
  ["an unsupported hint is dropped, or refused when required", TEXT_ONLY, base({ seed: 1 }), Param.Seed, Disposition.Drop, Disposition.Refuse],
  ["top_k on a model without it", TEXT_ONLY, base({ top_k: 5 }), Param.TopK, Disposition.Drop, Disposition.Refuse],
  ["json_object is emulated by a forced tool", TOOL_EMULATION, base({ response_format: { type: "json_object" } }), Param.ResponseFormat, Disposition.Emulate, Disposition.Emulate],
  ["json_object with no emulation", TEXT_ONLY, base({ response_format: { type: "json_object" } }), Param.ResponseFormat, Disposition.Drop, Disposition.Refuse],
  ["a strict schema that cannot be enforced is always refused", TEXT_ONLY, base({ response_format: { type: "json_schema", json_schema: { name: "x", strict: true, schema: {} } } }), Param.ResponseFormat, Disposition.Refuse, Disposition.Refuse],
  ["grammar is always refused", FULL, base({ response_format: { type: "grammar", grammar: "g" } as never }), Param.ResponseFormat, Disposition.Refuse, Disposition.Refuse],
  ["a forced tool choice without tools is always refused", FULL, base({ tool_choice: "required" }), Param.ToolChoice, Disposition.Refuse, Disposition.Refuse],
  ["a forced tool choice with tools passes", FULL, base({ tools: [tool], tool_choice: "required" }), Param.ToolChoice, Disposition.Pass, Disposition.Pass],
  ["logprobs asked and unsupported is always refused", TEXT_ONLY, base({ logprobs: true }), Param.Logprobs, Disposition.Refuse, Disposition.Refuse],
  ["an effort the model lacks is always refused", FULL, base({ reasoning: { effort: "xhigh" } }), Param.Reasoning, Disposition.Refuse, Disposition.Refuse],
  ["an effort the model has passes", FULL, base({ reasoning: { effort: "high" } }), Param.Reasoning, Disposition.Pass, Disposition.Pass],
  ["reasoning none on a model without reasoning is nothing to do", TEXT_ONLY, base({ reasoning: { effort: "none" } }), Param.Reasoning, "absent" as Disposition, "absent" as Disposition],
  [
    "an image to a text-only model is always refused",
    TEXT_ONLY,
    base({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/y.png" } }] }] }),
    Param.Temperature,
    Disposition.Refuse,
    Disposition.Refuse,
  ],
];

describe("the unsupported-parameter policy", () => {
  test.each(ROWS)("%s", (_name, capabilities, request, field, relaxed, strict) => {
    expect(dispositionFor(request, capabilities, false, field)).toBe(relaxed);
    expect(dispositionFor(request, capabilities, true, field)).toBe(strict);
  });

  test("unsupportedOf lists the set parameters the model does not", () => {
    expect(unsupportedOf(base({ temperature: 1, seed: 2, top_p: 0.5 }), TEXT_ONLY)).toEqual([Param.TopP, Param.Seed]);
  });
});
