import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { ScriptedGenerator, ann, answer, callThenAnswer, childrenOfLead, delegateAgent, subAgentWorld, toolCall } from "./SubAgentSupport";

const read = tool({
  name: "read",
  description: "Read a file.",
  input: z.object({ at: z.number() }),
  access: AiToolAccess.Read,
  run: ({ at }) => ({ at, text: "word ".repeat(400) }),
});

/** Six reads and an answer; a call that declares no tool is a compaction call. */
class Reader extends ScriptedGenerator {
  blocks = 0;
  private reads = 0;

  constructor() {
    super(answer("unused"));
  }

  private reply(request: Parameters<ScriptedGenerator["generate"]>[0]) {
    if (!request.tools?.length) {
      this.blocks += 1;
      return answer(JSON.stringify({ summary: "read so far", left_out: "", keep_messages: [] }));
    }
    this.reads += 1;
    const usage = AiUsageSchema.parse({ inputTokens: 500 * this.reads, outputTokens: 1 });
    return this.reads > 6 ? answer("done") : { ...toolCall("read", { id: `tu-${this.reads}`, input: { at: this.reads } }), usage };
  }

  override async generate(request: Parameters<ScriptedGenerator["generate"]>[0]) {
    return this.reply(request);
  }

  override async *stream(request: Parameters<ScriptedGenerator["stream"]>[0]) {
    yield this.reply(request);
  }
}

const TIGHT = { operations: { compaction: { operations: { context: { options: { trigger_mode: "every_tokens", trigger_tokens: 1_500, recent_tokens: 300, block_max_tokens: 400 } } } } } };

describe("an inline delegate compacts with its parent's settings", () => {
  test.each([
    ["the parent session sets a small trigger", TIGHT, true],
    ["the parent session sets none", {}, false],
  ])("%s", async (_name, config, compacts) => {
    const reader = new Reader();
    const world = await subAgentWorld(callThenAnswer("helper", "read the files"), () => [
      { name: "helper", description: "reads.", agent: delegateAgent("helper", reader, { tools: [read] }) },
    ]);
    await updateSessionSettings(world.env, { caller: ann, sessionId: world.session.id, config: SessionConfigSchema.parse(config) });
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    const stored = await world.uow.summaries.latest(child.id, child.activeTimelineId!);
    await world.uow.commit();
    expect(reader.blocks > 0).toBe(compacts);
    expect(stored !== null).toBe(compacts);
  });
});
