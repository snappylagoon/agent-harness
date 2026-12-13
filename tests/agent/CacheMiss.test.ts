import { describe, expect, test } from "bun:test";

import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { AiCachePointSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { cacheMissSuspected } from "@agent-harness/agent/engine/CacheMiss";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { ScriptedGenerator, answer, eventsOf, toolCall } from "./EngineSupport";

const pointed = (text: string): AiMessage => {
  const message = aiMessageFromText(AiRole.USER, text);
  return { ...message, content: [...message.content, AiCachePointSchema.parse({})] };
};
const plain = (text: string, role: AiRole = AiRole.USER): AiMessage => aiMessageFromText(role, text);

describe("a cache miss is suspected", () => {
  test.each([
    ["a cache point, an earlier call, nothing read", [pointed("a"), plain("b", AiRole.ASSISTANT), plain("c")], 0, true],
    ["the first call of a conversation (no assistant message yet)", [pointed("a")], 0, false],
    ["something was read", [pointed("a"), plain("b", AiRole.ASSISTANT)], 5, false],
    ["no cache point was sent", [plain("a"), plain("b", AiRole.ASSISTANT)], 0, false],
  ])("%s", (_name, messages, cacheReadTokens, expected) => {
    expect(cacheMissSuspected({ messages }, AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1, cacheReadTokens }))).toBe(expected);
  });

  test("the loop traces it once, on the second call and not the first", async () => {
    const generator = new ScriptedGenerator(toolCall("lookup", { id: "tu-1" }), answer("ok"));

    const { result, events } = await runDefault(new FakeRuntime(() => aiToolCompleted("x")), generator, { promptCaching: true });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "model.cache_miss_suspected").map((event) => [event.step, event.inputTokens, event.cacheWriteTokens])).toEqual([[2, 1, 0]]);
  });
});
