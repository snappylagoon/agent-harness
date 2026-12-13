import { describe, expect, test } from "bun:test";

import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { drive } from "@agent-harness/agent/harness/Drive";
import { AiHarnessSignalSchema } from "@agent-harness/agent/harness/Signals";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { agentContext, recordingStep } from "./EngineSupport";

async function* ending(status: AiTurnOutcome): AsyncGenerator<AiHarnessSignal, void, undefined> {
  yield AiHarnessSignalSchema.parse({ signal: "harness_end", status, reason: "stop", exhaustedBy: null });
}

const SAID = (messages: readonly AiMessage[]): number =>
  messages.filter((m) => m.role === AiRole.ASSISTANT && aiMessageText(m) === "Request canceled").length;

describe("a turn driven by a harness ends like a graph turn", () => {
  const table: readonly { status: AiTurnOutcome; says: number }[] = [
    { status: AiTurnOutcome.Canceled, says: 1 },
    { status: AiTurnOutcome.Completed, says: 0 },
    { status: AiTurnOutcome.Failed, says: 0 },
    { status: AiTurnOutcome.Exhausted, says: 0 },
  ];
  for (const { status, says } of table) {
    test(`ends ${status}: the cancel message is written ${says} time(s)`, async () => {
      const { step } = recordingStep();
      const result = await drive(ending(status), agentContext(), step, { name: "pi", closer: CLOSE });
      expect(result.status).toBe(status);
      expect(SAID(result.context.turn.messages)).toBe(says);
    });
  }
});
