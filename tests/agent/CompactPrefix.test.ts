import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { Compact } from "@agent-harness/agent/default/nodes/Compact";
import { AiAgentContextSchema, aiAgentContextSentMessages } from "@agent-harness/agent/records/Context";
import { ScriptedGenerator, agentContext, answer, recordingStep, user } from "./EngineSupport";

const assistant = (id: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, "reply", { id });

describe("under on_threshold and under the threshold, the sent prefix does not change from turn to turn", () => {
  test("ready checkpoints exist, nothing is bound, the earlier sent messages stay a byte-identical prefix", async () => {
    const checkpoint = { id: "cp1", content: "stored", throughTurnId: "t0", coveredTurnIds: ["a", "b", "c", "d", "e", "f", "g", "h"], coveredMessageIds: ["u1", "a1"] };
    const compact = new Compact({ over: 100_000, keepRecentTurns: 1 });
    const sent: string[][] = [];
    for (let turns = 3; turns <= 6; turns += 1) {
      const messages: AiMessage[] = [];
      for (let n = 1; n < turns; n += 1) {
        messages.push(user(`u${n}`, `question ${n}`), assistant(`a${n}`));
      }
      messages.push(user(`u${turns}`, `question ${turns}`));
      const context = AiAgentContextSchema.parse({ ...agentContext(messages, { turnLength: 1 }), availableSummaries: [checkpoint] });
      const generator = new ScriptedGenerator(answer("{}"));
      const out = await compact.run({ context }, recordingStep(generator).step);
      expect(out.messages).toHaveLength(0);
      expect(generator.calls).toBe(0);
      sent.push(aiAgentContextSentMessages(context).map((message) => JSON.stringify(message)));
    }
    for (let n = 1; n < sent.length; n += 1) {
      const before = sent[n - 1] ?? [];
      expect((sent[n] ?? []).slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    }
  });
});
