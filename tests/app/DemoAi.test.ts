import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { KINDS } from "../../packages/core/src/ai/Kinds";
import { AiErrorCode } from "../../packages/core/src/ErrorCodes";

// The demo's model API: the capabilities of the kinds table, the models by output modality, and 501 for what the demo does not call.

describe("the demo model API", () => {
  const { ai } = createDemoBackend();

  test("capabilities lists every kind of the table, reserved ones with their blocker", async () => {
    const { data } = await ai.capabilities.get();
    expect(data.kinds.map((kind) => kind.id)).toEqual(KINDS.map((row) => row.id));
    for (const kind of data.kinds) {
      expect(kind.implemented).toBe(kind.blocker === null);
    }
  });

  test.each([
    [undefined, "demo:fast", true],
    [undefined, "demo:embed", true],
    ["text", "demo:fast", true],
    ["text", "demo:embed", false],
    ["embeddings", "demo:embed", true],
    ["embeddings", "demo:fast", false],
  ] as const)("models filtered by %p: %s listed is %p", async (modality, id, listed) => {
    const { data } = await ai.models.list(modality === undefined ? undefined : { outputModalities: modality });
    expect(data.data.some((model) => model.id === id)).toBe(listed);
  });

  test("a call to any kind answers 501 kind_not_implemented", async () => {
    const failed = await ai.embeddings.create({ model: "demo:embed", input: "x" }).catch((error: unknown) => error);
    expect(failed).toMatchObject({ code: AiErrorCode.KindNotImplemented, status: 501 });
  });
});
