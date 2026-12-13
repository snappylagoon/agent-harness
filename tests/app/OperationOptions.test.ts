import { expect, test } from "bun:test";

import { demoCatalogue } from "@agent-harness/app/demo/Operations";
import { findAspect } from "@agent-harness/app/features/operations/Catalogue";
import type { OperationCatalogue } from "@agent-harness/app/features/operations/Catalogue";
import { SessionsView } from "@agent-harness/app/features/operations/View";
import { optionFieldsOf, parseOption, readOption, setOptionAt } from "@agent-harness/app/features/settings/OperationOptions";
import type { OptionKind } from "@agent-harness/app/features/settings/OperationOptions";
import { withView } from "@agent-harness/app/features/settings/SessionsView";

// The pure parts of the Operations view: the typed options a card draws from a JSON Schema, and the address of a view.

const catalogue = demoCatalogue() as unknown as OperationCatalogue;

test.each<[string, Record<string, unknown>, [string[], OptionKind]]>([
  ["a boolean", { properties: { on: { type: "boolean" } } }, [["on"], "boolean"]],
  ["an integer with a minimum", { properties: { n: { type: "integer", minimum: 1 } } }, [["n"], "number"]],
  ["an enum", { properties: { mode: { enum: ["a", "b"] } } }, [["mode"], "enum"]],
  ["an optional text", { properties: { text: { anyOf: [{ type: "string" }, { type: "null" }] } } }, [["text"], "text"]],
  ["a list of strings", { properties: { kinds: { type: "array", items: { type: "string" } } } }, [["kinds"], "list"]],
  ["a nested group", { properties: { labels: { type: "object", properties: { mode: { enum: ["off", "on"] } } } } }, [["labels", "mode"], "enum"]],
])("the options schema with %s gives one field", (_what, schema, [path, kind]) => {
  expect(optionFieldsOf(schema).map((field) => ({ path: [...field.path], kind: field.kind }))).toEqual([{ path, kind }]);
});

test("the memory aspect offers its labels mode as an enum of the schema's values", () => {
  const field = optionFieldsOf(findAspect(catalogue, "memory")!.optionsSchema as Record<string, unknown>).find((one) => one.path.join(".") === "labels.mode");
  expect(field).toMatchObject({ kind: "enum", choices: ["off", "existing", "create"] });
});

test.each<[string, string, unknown]>([
  ["blank", "", undefined],
  ["a number", " 3 ", 3],
  ["junk", "x", null],
])("a number option typed as %j is %j", (_what, text, expected) => {
  expect(parseOption({ path: ["n"], label: "N", description: undefined, kind: "number", integer: true, min: 1, max: undefined, choices: [], fallback: undefined }, text)).toBe(expected);
});

test("setting a nested option writes the group, and clearing it leaves nothing behind", () => {
  const scope = { aspect: "memory" };
  const set = setOptionAt({}, scope, ["labels", "mode"], "off");
  expect(set).toEqual({ memory: { options: { labels: { mode: "off" } } } });
  expect(readOption(set, scope, ["labels", "mode"])).toBe("off");
  expect(setOptionAt(set, scope, ["labels", "mode"], undefined)).toEqual({});
});

test.each([
  ["/settings?tab=types", SessionsView.Operations, "/settings?tab=types&view=operations"],
  ["/settings?tab=types&view=operations", SessionsView.General, "/settings?tab=types"],
  ["/settings?tab=types&key=a&view=operations", SessionsView.Operations, "/settings?tab=types&key=a&view=operations"],
  ["/settings", SessionsView.Operations, "/settings?view=operations"],
])("the address %s with the %s view is %s", (address, view, expected) => {
  expect(withView(address, view)).toBe(expected);
});
