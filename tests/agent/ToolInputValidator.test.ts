import { describe, expect, test } from "bun:test";

import "@agent-harness/host/PluginBindings";
import { createToolInputValidator } from "@agent-harness/agent";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";

const drafts = {
  default: undefined,
  "draft-07": "http://json-schema.org/draft-07/schema#",
  "2019-09": "https://json-schema.org/draft/2019-09/schema",
  "2020-12": "https://json-schema.org/draft/2020-12/schema",
} as const;

const schemaFor = (draft: string | undefined): Record<string, unknown> => ({
  type: "object",
  ...(draft === undefined ? {} : { $schema: draft }),
  properties: { a: { type: "string" }, b: { type: "integer" } },
  required: ["a", "b"],
  additionalProperties: false,
});

function runtimeFor(schema: Record<string, unknown>): RegistryToolRuntime {
  const entries: Record<string, { description: string; inputSchema: Record<string, unknown>; handler: () => string }> = {
    probe: { description: "a probe", inputSchema: schema, handler: () => "ran" },
  };
  const ctx = {
    tools: {
      ids: () => Object.keys(entries),
      get: (id: string) => entries[id],
      require: (id: string) => entries[id],
    },
  };
  return new RegistryToolRuntime(ctx as never);
}

function call(schema: Record<string, unknown>, input: Record<string, unknown>) {
  return runtimeFor(schema).invoke(AiToolInvocationSchema.parse({
    callId: "c",
    tool: "probe",
    input,
    enabled: aiToolListOf(["probe"]),
    conversationId: "11111111111141118111111111111111",
  }));
}

describe("createToolInputValidator", () => {
  test.each(Object.entries(drafts))("%s: returns undefined when valid and all errorsText entries when invalid", (_name, draft) => {
    const validate = createToolInputValidator()(schemaFor(draft));
    expect(validate({ a: "x", b: 1 })).toBeUndefined();
    const wrong = validate({ a: 1 });
    expect(wrong).toContain("input must have required property 'b'");
    expect(wrong).toContain("input/a must be string");
  });

  test("a 2020-12 schema follows $ref into $defs", () => {
    const validate = createToolInputValidator()({
      type: "object",
      $schema: drafts["2020-12"],
      properties: { value: { $ref: "#/$defs/leaf" } },
      $defs: { leaf: { type: "array", items: { $ref: "#/$defs/leaf" } } },
    });
    expect(validate({ value: [[], [[]]] })).toBeUndefined();
    expect(validate({ value: "x" })).toContain("input/value must be array");
  });

  test("malformed schemas keep the unsupported and unresolved errors", () => {
    expect(() => createToolInputValidator()({ type: "object", $schema: "https://example.com/my-draft" }))
      .toThrow("unsupported $schema 'https://example.com/my-draft'");
    expect(() => createToolInputValidator()({ type: "object", properties: { a: { $ref: "#/$defs/missing" } } }))
      .toThrow("can't resolve reference");
  });

  test("a validator compiles once per schema object and recompiles a changed schema", () => {
    let reads = 0;
    const schema = {
      get type() {
        reads += 1;
        return "object";
      },
      properties: { a: { type: "number" } },
      required: ["a"],
    };
    const validateSchema = createToolInputValidator();
    const first = validateSchema(schema);
    const compiled = reads;
    expect(compiled).toBeGreaterThan(0);
    expect(validateSchema(schema)({ a: 1 })).toBeUndefined();
    expect(reads).toBe(compiled);
    expect(first({})).toContain("input must have required property 'a'");
    const beforeOther = reads;
    const other = { get type() { reads += 1; return "object"; }, properties: { a: { type: "string" } }, required: ["a"] };
    expect(validateSchema(other)({ a: "x" })).toBeUndefined();
    expect(reads).toBeGreaterThan(beforeOther);
  });

  test("the RegistryToolRuntime uses the host validator factory for invalid_input and bad_schema", async () => {
    expect(await call(schemaFor(drafts["2020-12"]), { a: "x", b: 1 })).toMatchObject({ kind: "completed", output: "ran" });
    const invalid = await call(schemaFor(drafts["2019-09"]), { a: 1 });
    expect(invalid.kind).toBe("failed");
    if (invalid.kind === "failed") {
      expect(invalid.error.code).toBe("invalid_input");
      expect(invalid.error.message).toContain("input must have required property 'b'");
    }
    const bad = await call({ type: "object", $schema: "https://example.com/my-draft" }, {});
    expect(bad.kind).toBe("failed");
    if (bad.kind === "failed") {
      expect(bad.error.code).toBe("bad_schema");
      expect(bad.error.message).toContain("unsupported $schema 'https://example.com/my-draft'");
    }
  });
});
