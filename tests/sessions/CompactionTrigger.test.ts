import { describe, expect, test } from "bun:test";

import { newSessionSettings } from "@agent-harness/sessions/records/index";
import { compactionTriggerOf } from "@agent-harness/sessions/services/CompactionTrigger";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { ScriptedGenerator, answer } from "./SubAgentSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const client = (input: Record<string, number>) => ({
  capabilities: async () => ({ input }),
  textSettings: async () => ({ maxOutputTokens: 8_000 }),
});

async function triggerWith(config: Record<string, unknown>, options: { readonly input?: Record<string, number>; readonly harness?: string } = {}): Promise<number | null> {
  const w = await freshEnv(new ScriptedGenerator(answer("x")));
  await w.uow.sessionSettings.add(newSessionSettings({ sessionId: w.session.id, version: 1, config: SessionConfigSchema.parse(config), createdAt: w.clock.now() }));
  await w.uow.commit();
  const env = { ...w.env, client: client(options.input ?? { maxTokens: 200_000 }) as never };
  return await compactionTriggerOf(env, w.session, ann, { model: "demo:m", harness: options.harness ?? null });
}

const context = (value: Record<string, unknown>) => ({ operations: { compaction: { operations: { context: value } } } });

describe("the compaction trigger a session shows", () => {
  test.each<[string, Parameters<typeof triggerWith>[0], Parameters<typeof triggerWith>[1], number | null]>([
    ["default window mode", {}, {}, 167_500],
    ["a smaller ratio", context({ options: { trigger_ratio: 0.5 } }), {}, 77_500],
    ["every_tokens", context({ options: { trigger_mode: "every_tokens", trigger_tokens: 32_000 } }), {}, 32_000],
    ["the smaller input limit", {}, { input: { maxTokens: 200_000, maxPromptTokens: 100_000 } }, 77_000],
    ["compaction off", context({ enabled: false }), {}, null],
    ["a model with no published limit", {}, { input: {} }, null],
    ["another harness", {}, { harness: "codex" }, null],
  ])("%s", async (_name, config, options, trigger) => {
    expect(await triggerWith(config, options)).toBe(trigger);
  });
});
