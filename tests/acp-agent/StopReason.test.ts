import { describe, expect, it } from "bun:test";
import { AcpStopReason } from "../../packages/acp/src";
import { stopReasonOf, TurnEndResultKind } from "../../packages/acp-agent/src";
import { AiBudgetDimension } from "../../packages/agent/src/records/Context";
import { AiTurnEnd } from "../../packages/agent/src/records/TurnEnd";
import { AiCallErrorKind } from "../../packages/core/src/Errors";

const error = (kind: AiCallErrorKind) => ({ kind, code: "x", message: `${kind} happened`, retryable: false, partial: null });
const stop = (stopReason: AcpStopReason) => ({ kind: TurnEndResultKind.Stop, stopReason });

describe("stopReasonOf", () => {
  const rows: ReadonlyArray<readonly [string, AiTurnEnd, unknown]> = [
    ["completed", AiTurnEnd.completed(), stop(AcpStopReason.EndTurn)],
    ["canceled", AiTurnEnd.canceled("user"), stop(AcpStopReason.Cancelled)],
    ["exhausted tokens", AiTurnEnd.exhausted(AiBudgetDimension.Tokens), stop(AcpStopReason.MaxTokens)],
    ["exhausted steps", AiTurnEnd.exhausted(AiBudgetDimension.Steps), stop(AcpStopReason.MaxTurnRequests)],
    ["exhausted cost", AiTurnEnd.exhausted(AiBudgetDimension.Cost), stop(AcpStopReason.MaxTurnRequests)],
    ["exhausted seconds", AiTurnEnd.exhausted(AiBudgetDimension.Seconds), stop(AcpStopReason.MaxTurnRequests)],
    ["failed content_filter", AiTurnEnd.failed(error(AiCallErrorKind.ContentFilter)), stop(AcpStopReason.Refusal)],
    ["failed transport", AiTurnEnd.failed(error(AiCallErrorKind.Transport)), { kind: TurnEndResultKind.Error, message: "transport happened" }],
    ["failed request", AiTurnEnd.failed(error(AiCallErrorKind.Request)), { kind: TurnEndResultKind.Error, message: "request happened" }],
    ["suspended", { ...AiTurnEnd.completed(), status: "suspended" } as unknown as AiTurnEnd, { kind: TurnEndResultKind.Suspended }],
  ];
  for (const [name, end, expected] of rows) {
    it(name, () => {
      expect(stopReasonOf(end)).toEqual(expected as never);
    });
  }
});
