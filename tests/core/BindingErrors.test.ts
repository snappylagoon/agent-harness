import { describe, expect, test } from "bun:test";

import { callErrorOfChat } from "@agent-harness/core/converters/Boundary";
import { bedrockError } from "@agent-harness/core/converters/bedrock";
import { errorFromStatus } from "@agent-harness/core/bindings/ollama/Chat";

describe("a request refused for its size is context_overflow, whichever binding classifies it", () => {
  test.each([
    ["Input is too long for this model", "context_overflow"],
    ["the context length of 4096 was exceeded", "context_overflow"],
    ["prompt exceeds the context window", "context_overflow"],
    ["unknown parameter: foo", "other"],
  ])("%s", (message, expected) => {
    const bedrock = callErrorOfChat(bedrockError({ name: "ValidationException", message }));
    const ollama = errorFromStatus(400, JSON.stringify({ error: message }), { modelId: "m" });
    expect([bedrock.code === "context_overflow" ? "context_overflow" : "other", ollama.code === "context_overflow" ? "context_overflow" : "other"]).toEqual([expected, expected]);
  });
});
