import { describe, expect, test } from "bun:test";

import { schemaNote, schemaRows, typeLabel } from "@agent-harness/app/features/inspect/Schema";

// How a JSON Schema is read for the person who inspects a tool: its type words, its rows, and what is said of a schema that has none.

describe("typeLabel", () => {
  test.each([
    ["a plain type", { type: "string" }, "string"],
    ["a list of types", { type: ["string", "null"] }, "string | null"],
    ["an array of a type", { type: "array", items: { type: "string" } }, "array of string"],
    ["an array with no items", { type: "array" }, "array"],
    ["an array of arrays", { type: "array", items: { type: "array", items: { type: "integer" } } }, "array of array of integer"],
    ["anyOf", { anyOf: [{ type: "string" }, { type: "number" }] }, "string | number"],
    ["oneOf with a repeat", { oneOf: [{ type: "string" }, { type: "string" }, { type: "null" }] }, "string | null"],
    ["a constant", { const: "on" }, 'constant "on"'],
    ["no type but properties", { properties: { a: { type: "string" } } }, "object"],
    ["nothing said", {}, "any"],
    ["not a schema", "string", "any"],
  ])("%s", (_name, schema, expected) => {
    expect(typeLabel(schema)).toBe(expected);
  });
});

describe("schemaRows", () => {
  const schema = {
    type: "object",
    properties: {
      path: { type: "string", description: "The file" },
      offset: { type: "integer", default: 0 },
      mode: { type: "string", enum: ["r", "w"], description: "How" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["path"],
  };

  test("one row per property, in the schema's order, with what each says", () => {
    expect(schemaRows(schema)).toEqual([
      { name: "path", type: "string", required: true, description: "The file", defaultValue: null, choices: [] },
      { name: "offset", type: "integer", required: false, description: "", defaultValue: "0", choices: [] },
      { name: "mode", type: "string", required: false, description: "How", defaultValue: null, choices: ["r", "w"] },
      { name: "tags", type: "array of string", required: false, description: "", defaultValue: null, choices: [] },
    ]);
  });

  test.each([
    ["no properties", { type: "object" }],
    ["not an object", "x"],
    ["nothing", undefined],
  ])("%s has no rows", (_name, value) => {
    expect(schemaRows(value)).toEqual([]);
  });

  test("a default that is text is quoted, and one that is false is kept", () => {
    const rows = schemaRows({ properties: { a: { type: "string", default: "x" }, b: { type: "boolean", default: false } } });
    expect(rows.map((row) => row.defaultValue)).toEqual(['"x"', "false"]);
  });
});

describe("schemaNote", () => {
  test.each([
    ["an object with properties says nothing: the table does", { type: "object", properties: { a: { type: "string" } } }, null],
    ["an empty schema takes nothing", {}, "It takes nothing."],
    ["an object with an empty properties map takes nothing", { type: "object", properties: {} }, "It takes nothing."],
    ["a schema of a plain value", { type: "string" }, "A value of type string."],
    ["not a schema", null, "It takes nothing."],
  ])("%s", (_name, schema, expected) => {
    expect(schemaNote(schema)).toBe(expected);
  });
});
