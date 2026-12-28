import { assertNever, type AiRuntimeUpdate } from "@agent-harness/core";
import type { SessionTurn } from "./records";
import { SeparatorKind, reasoningOf, separatorsOfTurn, type TurnSeparator } from "./Separators";
import { splitAddress } from "./Usage";

type RuntimeContext = {
  sessionId: string | null;
  model: string | null;
  reasoning: string | null;
  window: number | null;
  at: number;
} & ({ status: "pending"; awaitingAfter?: true } | { status: "reported"; used: number });

export function runtimeOf(turn: SessionTurn): RuntimeContext | undefined {
  return turn.snapshot["runtimeContext"] as RuntimeContext | undefined;
}

// Usage replaces the reading. Compaction and a different model invalidate it.
// A window hint only refines the active model. Neither settings nor hints bill tokens.
export function runtimeTransition(turn: SessionTurn, update: AiRuntimeUpdate, sessionId: string | null, at: number):
  { state: RuntimeContext; separator?: TurnSeparator; revised?: TurnSeparator[] } | null {
  const prior = runtimeOf(turn);
  const current: RuntimeContext = prior && (!sessionId || !prior.sessionId || prior.sessionId === sessionId)
    ? prior
    : { status: "pending", sessionId, model: turn.model ? splitAddress(turn.model)[1] : null,
        reasoning: reasoningOf(turn.snapshot["settings"]), window: null, at };
  const base = { sessionId: sessionId ?? current.sessionId, model: current.model, reasoning: current.reasoning, window: current.window, at };
  switch (update.kind) {
    case "compacting":
    case "compaction_failed":
      // Progress belongs to the live feed. Keep the last reading until completion.
      return null;
    case "usage": {
      const state: RuntimeContext = { ...base, status: "reported", used: update.used, window: update.window ?? current.window };
      if (current.status === "pending" && current.awaitingAfter) {
        const revised = separatorsOfTurn(turn);
        const index = revised.findLastIndex(row => row.kind === SeparatorKind.Compacted);
        const row = revised[index];
        if (row?.kind === SeparatorKind.Compacted && row.placement === "during" && row.tokensAfter === null) {
          revised[index] = { ...row, tokensAfter: update.used };
          return { state, revised };
        }
      }
      return { state };
    }
    case "window":
      if (current.model?.replace(/\[1m\]$/i, "") !== update.model.replace(/\[1m\]$/i, "")) return null;
      return { state: { ...current, window: update.window } };
    case "settings": {
      const model = update.model ?? current.model;
      const reasoning = update.reasoning === undefined ? current.reasoning : update.reasoning;
      const changed = model !== current.model;
      const state: RuntimeContext = changed ? { ...base, model, reasoning, status: "pending", window: null } : { ...current, reasoning };
      if (!changed && reasoning === current.reasoning) return prior === current ? null : { state };
      const switched = changed && update.resolved !== true;
      if (!switched && reasoning === current.reasoning) return { state };
      return { state, separator: {
        kind: SeparatorKind.SettingsChanged, harness: null,
        model: switched ? { from: current.model, to: model } : null,
        reasoning: reasoning === current.reasoning ? null : { from: current.reasoning, to: reasoning },
      } };
    }
    case "compacted":
      return { state: update.after === undefined ? { ...base, status: "pending", awaitingAfter: true } : { ...base, status: "reported", used: update.after }, separator: {
        kind: SeparatorKind.Compacted, summaryId: null, summaryMessageId: null, revision: null, turnsCovered: 0,
        tokensBefore: update.before ?? (current.status === "reported" ? current.used : null),
        tokensAfter: update.after ?? null, trigger: "tokens", placement: "during",
      } };
    default:
      return assertNever(update, "runtime update");
  }
}
