import { decimalAdd } from "@agent-harness/agent";
import { isResolvedModel } from "@agent-harness/core";
import type { Session } from "@agent-harness/sessions";
import { sessionTurnStateTerminal } from "@agent-harness/sessions";

import type { MeterReading } from "../MeterNote";
import type { MethodsContext } from "./Context";

export function meterReaderOf(ctx: Pick<MethodsContext, "withEnv">, session: Session, now: () => Date = () => new Date()): () => Promise<MeterReading | null> {
  return async () =>
    ctx.withEnv(async (env) => {
      if (session.activeTimelineId === null || session.activeTimelineId === undefined) {
        return null;
      }
      const turns = await env.uow.turns.onTimeline(session.activeTimelineId);
      const done = turns.filter((turn) => sessionTurnStateTerminal(turn.state));
      if (done.length === 0) {
        return null;
      }
      const depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
      const ids = turns.map((turn) => turn.id);
      const calls = (await env.uow.usage.contextsOfTurns(ids)).filter((row) => row.purpose === "turn");
      calls.sort((a, b) => (depth.get(a.turnId) ?? 0) - (depth.get(b.turnId) ?? 0) || a.step - b.step || a.at.getTime() - b.at.getTime());
      const last = calls[calls.length - 1];
      if (last === undefined) {
        return null;
      }
      let windowTokens: number | null = null;
      const answered = (await env.uow.usage.callsOfTurns([last.turnId])).find((row) => row.messageId === last.messageId);
      if (env.client !== null && answered?.provider !== null && answered?.provider !== undefined) {
        const resolved = await env.client.resolve(`${answered.provider}:${last.model}`);
        windowTokens = isResolvedModel(resolved) ? (resolved.capabilities.input.maxTokens ?? null) : null;
      }
      let costUsd: string | null = "0";
      for (const turn of done) {
        costUsd = costUsd === null || turn.costUsd === null ? null : decimalAdd(costUsd, turn.costUsd);
      }
      const began = turns.find((turn) => turn.startedAt !== null)?.startedAt ?? null;
      return { turn: done.length + 1, contextTokens: last.inputTokens, windowTokens, costUsd, elapsedMs: began === null ? 0 : now().getTime() - began.getTime() };
    });
}
