import { afterEach, describe, expect, test } from "bun:test";

import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";

// The registry runtime checks a call's input against the tool's own schema before the tool runs. A schema names its draft (`$schema`): a newer MCP server's tools say
// 2020-12, and a checker that only knows draft-07 used to throw on them, so every call of such a server failed (`no schema with key or ref`).

const kernels: IKernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

const DRAFTS = {
  none: undefined,
  "draft-07": "http://json-schema.org/draft-07/schema#",
  "2019-09": "https://json-schema.org/draft/2019-09/schema",
  "2020-12": "https://json-schema.org/draft/2020-12/schema",
} as const;

const schemaOf = (draft: string | undefined): Record<string, unknown> => ({
  type: "object",
  ...(draft === undefined ? {} : { $schema: draft }),
  properties: { vault: { type: "string" }, limit: { type: "integer", minimum: 1 } },
  required: ["vault"],
  additionalProperties: false,
});

async function call(schema: Record<string, unknown>, input: Record<string, unknown>): Promise<AiToolOutcome> {
  const kernel = await bootHarness({ plugins: [] as never });
  kernels.push(kernel);
  kernel.root.tools.register("probe", { description: "a probe", inputSchema: schema, handler: () => "ran" } as never, kernel.root);
  const runtime = new RegistryToolRuntime(kernel.root);
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c", tool: "probe", input, enabled: aiToolListOf(["probe"]), conversationId: "11111111111141118111111111111111" }));
}

const failure = (outcome: AiToolOutcome): string => (outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind);

describe("a tool's input schema, by the draft it names", () => {
  test.each(Object.entries(DRAFTS))("%s: a call that fits runs, and one that does not is refused as invalid_input", async (_name, draft) => {
    const schema = schemaOf(draft);
    expect(await call(schema, { vault: "v", limit: 5 })).toMatchObject({ kind: "completed", output: "ran" });
    expect(failure(await call(schema, { limit: 5 }))).toStartWith("invalid_input:");
    expect(failure(await call(schema, { vault: "v", limit: 0 }))).toStartWith("invalid_input:");
    expect(failure(await call(schema, { vault: "v", extra: true }))).toStartWith("invalid_input:");
  });

  test("a schema with `$defs` and a `$ref` into them (2020-12) is followed", async () => {
    const schema = { type: "object", $schema: DRAFTS["2020-12"], properties: { value: { $ref: "#/$defs/leaf" } }, $defs: { leaf: { type: "array", items: { $ref: "#/$defs/leaf" } } } };
    expect(await call(schema, { value: [[], [[]]] })).toMatchObject({ kind: "completed" });
    expect(failure(await call(schema, { value: "x" }))).toStartWith("invalid_input:");
  });

  test.each([
    ["a draft it does not know", { type: "object", $schema: "https://example.com/my-draft" }, "unsupported $schema"],
    ["a `$ref` to nothing", { type: "object", properties: { a: { $ref: "#/$defs/missing" } } }, "can't resolve reference"],
  ])("%s is the tool's fault: bad_schema, and the tool is not run", async (_name, schema, said) => {
    const outcome = failure(await call(schema, {}));
    expect(outcome).toStartWith("bad_schema:");
    expect(outcome).toContain(said);
  });
});
