import { describe, expect, test } from "bun:test";

import type { IAiGenerator } from "@agent-harness/core/Execution";
import { AiCacheTtl, AiRole, aiMessageCachePoints } from "@agent-harness/core/Messages";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { withCachePoint } from "@agent-harness/agent/engine/Caching";
import { ModelInputSchema } from "@agent-harness/agent/records/ModelInput";
import type { ModelInput } from "@agent-harness/agent/records/ModelInput";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import { ScriptedGenerator, answer, recordingStep } from "./EngineSupport";

const TOOL = { name: "weather", description: "Weather for a city.", inputSchema: { type: "object", properties: {} } };

/** A request with a system block, a tool and `words` words of user text. */
function requestOf(words: number): ModelInput {
  return ModelInputSchema.parse({
    system: { role: AiRole.SYSTEM, content: [{ kind: "text", text: "Be brief and kind." }] },
    messages: [{ role: AiRole.USER, content: [{ kind: "text", text: "word ".repeat(words) }] }],
    tools: [TOOL],
    settings: { kind: "text", modelId: "test:m", maxOutputTokens: 100 },
  });
}

type Caps = Parameters<typeof textInTextOut>[0];

function generatorOf(caps: Partial<Caps>): IAiGenerator {
  const generator = new ScriptedGenerator(answer("ok"));
  generator.capabilities = async () => textInTextOut({ contextTokens: 100_000, outputTokens: 4096, cachePoints: true, ...caps });
  return generator;
}

type Placed = { system: boolean; tools: boolean; message: number; ttl: string | undefined };

async function placed(caps: Partial<Caps>, extra: Partial<AiGraphStep>, words = 3000): Promise<Placed> {
  const { step } = recordingStep(generatorOf(caps), { extra });
  const sent = await withCachePoint(requestOf(words), step);
  const point = aiMessageCachePoints(sent.messages[0]!)[0];
  return {
    system: sent.systemCachePoint !== undefined,
    tools: sent.toolsCachePoint !== undefined,
    message: aiMessageCachePoints(sent.messages[0]!).length,
    ttl: point?.ttl,
  };
}

const GIVEN = { cachePointsMax: 4 };
const MESSAGE_ONLY: Placed = { system: false, tools: false, message: 1, ttl: undefined };

describe("cache points: the message end, the prefix, the lifetime", () => {
  const rows: { name: string; caps: Partial<Caps>; extra: Partial<AiGraphStep>; want: Placed }[] = [
    { name: "default: the message end only", caps: GIVEN, extra: {}, want: MESSAGE_ONLY },
    { name: "a model that turns them on by default (Claude): all three", caps: { ...GIVEN, cachePrefixPointsDefault: true }, extra: {}, want: { ...MESSAGE_ONLY, system: true, tools: true } },
    { name: "that model, the agent says off: the message end only", caps: { ...GIVEN, cachePrefixPointsDefault: true }, extra: { cachePrefixPoints: false }, want: MESSAGE_ONLY },
    { name: "a model with no such default, the agent says on: all three", caps: GIVEN, extra: { cachePrefixPoints: true }, want: { ...MESSAGE_ONLY, system: true, tools: true } },
    { name: "a default of on but no known limit: the message end only", caps: { cachePrefixPointsDefault: true }, extra: {}, want: MESSAGE_ONLY },
    { name: "prefix points on, limit known: all three", caps: GIVEN, extra: { cachePrefixPoints: true }, want: { ...MESSAGE_ONLY, system: true, tools: true } },
    { name: "prefix points on, no known limit: the message end only", caps: {}, extra: { cachePrefixPoints: true }, want: MESSAGE_ONLY },
    { name: "a limit of 1 leaves the message end alone", caps: { cachePointsMax: 1 }, extra: { cachePrefixPoints: true }, want: MESSAGE_ONLY },
    { name: "a limit of 2 stops at the system", caps: { cachePointsMax: 2 }, extra: { cachePrefixPoints: true }, want: { ...MESSAGE_ONLY, system: true } },
    { name: "1 hour on a model that takes it", caps: { cacheTtl1h: true }, extra: { cacheTtl: AiCacheTtl.OneHour }, want: { ...MESSAGE_ONLY, ttl: AiCacheTtl.OneHour } },
    { name: "1 hour on a model that does not say: the default lifetime", caps: {}, extra: { cacheTtl: AiCacheTtl.OneHour }, want: MESSAGE_ONLY },
    { name: "5 minutes asked: the default, no ttl on the wire", caps: { cacheTtl1h: true }, extra: { cacheTtl: AiCacheTtl.FiveMinutes }, want: MESSAGE_ONLY },
    { name: "caching off: nothing", caps: GIVEN, extra: { promptCaching: false, cachePrefixPoints: true }, want: { system: false, tools: false, message: 0, ttl: undefined } },
    { name: "a model without cache points: nothing", caps: { cachePoints: false, ...GIVEN }, extra: { cachePrefixPoints: true }, want: { system: false, tools: false, message: 0, ttl: undefined } },
  ];
  test.each(rows)("$name", async ({ caps, extra, want }) => {
    expect(await placed(caps, extra)).toEqual(want);
  });
});

describe("cache points: a prefix certainly below the provider's minimum gets none", () => {
  const rows: { name: string; min: number | undefined; words: number; message: number }[] = [
    { name: "small and a minimum of 4096: skipped", min: 4096, words: 5, message: 0 },
    { name: "large and a minimum of 4096: placed", min: 4096, words: 6000, message: 1 },
    { name: "near the minimum: placed (not certain)", min: 4096, words: 1800, message: 1 },
    { name: "small and no known minimum: placed", min: undefined, words: 5, message: 1 },
  ];
  test.each(rows)("$name", async ({ min, words, message }) => {
    const caps: Partial<Caps> = min === undefined ? {} : { cacheMinTokens: min };
    expect((await placed(caps, {}, words)).message).toBe(message);
  });

  test("the system and tool points are judged by their own prefix", async () => {
    // the whole request is big, the tools and the system are not: only the message end qualifies
    const out = await placed({ cacheMinTokens: 4096, cachePointsMax: 4 }, { cachePrefixPoints: true }, 6000);
    expect(out).toEqual(MESSAGE_ONLY);
  });
});
