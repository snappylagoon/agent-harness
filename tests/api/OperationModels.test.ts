import { expect, test } from "bun:test";

import { parseOperationModels } from "@agent-harness/api/Serve";

test.each([
  ["a map", '{"catalogue.select":"gw:small"}', { "catalogue.select": "gw:small" }],
  ["an empty map", "{}", {}],
])("AGENT_HARNESS_OPERATION_MODELS: %s is read", (_label, text, expected) => {
  expect(parseOperationModels(text)).toEqual(expected);
});

test.each([
  ["invalid JSON", "{nope"],
  ["an array", '["gw:small"]'],
  ["a non-string address", '{"catalogue.select":3}'],
  ["an empty address", '{"catalogue.select":""}'],
])("AGENT_HARNESS_OPERATION_MODELS: %s is refused", (_label, text) => {
  expect(() => parseOperationModels(text)).toThrow("AGENT_HARNESS_OPERATION_MODELS must be a JSON map");
});
