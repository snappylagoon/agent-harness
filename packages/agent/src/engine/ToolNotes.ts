/**
 * What a runtime wrapper did to a call's outcome, announced before its `tool.result`: the graph's `run tools` and a
 * harness's `drive` both end a call through `announce`, so a subscriber hears the same either way.
 */

import type { AiToolCall } from "../tools/Call";
import type { AiToolCompleted, AiToolFailed } from "../tools/Contract";
import { AiToolMockAppliedEvent, AiToolRedactedEvent } from "../events/Kinds";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";

export async function announce(step: AiGraphStep, call: AiToolCall, outcome: AiToolCompleted | AiToolFailed): Promise<void> {
  const provenance = outcome.provenance;
  if (provenance === null) {
    return;
  }
  if (provenance.mockSequence !== null) {
    await emitEvent(step, AiToolMockAppliedEvent, { call, mock: provenance.mock, sequence: provenance.mockSequence });
  }
  if (Object.keys(provenance.redacted).length > 0) {
    await emitEvent(step, AiToolRedactedEvent, { call, findings: { ...provenance.redacted } });
  }
}
