// ===========================================================================================================
// INTEGRATION POINT. Everything that depends on how the new compaction is built is in this file, and only here:
// the setting names, the operation that /compact runs, how a model call is recognised, and every assertion about
// compaction records (docs/specs/2026-12-28-compaction-for-every-session.md). Adjust this file, not the scenarios.
// ===========================================================================================================
import { aiMessageExtensions, OPERATIONS } from "@agent-harness/core";
import { FACT_EXTRACTION_PROMPT, SUMMARIZE_PROMPT, TITLE_PROMPT, TURN_SUMMARY_PROMPT } from "@agent-harness/core/operations/Prompts";
import { AiSummaryFailedExtension } from "@agent-harness/agent/records/Messages";
import { SessionConfigSchema } from "@agent-harness/sessions/records/index";
import type { SessionConfig } from "@agent-harness/sessions/records/index";
import { SeparatorKind, separatorsOfTurn } from "@agent-harness/sessions/Separators";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

export const TRIGGER_MODES = ["window", "every_tokens"] as const;
export type TriggerMode = (typeof TRIGGER_MODES)[number];

export const SIZES = { trigger_ratio: 0.95, trigger_tokens: 8000, recent_tokens: 3000, block_max_tokens: 1500, long_turn_tokens: 2000 } as const;

export const COMPACT_OPERATION = OPERATIONS["compaction.context"].id;

export const Operation = { Generate: "generate", Compaction: "compaction", TurnSummary: "turn_summary", Facts: "facts", Other: "other" } as const;
export type Operation = (typeof Operation)[keyof typeof Operation];

const opening = (prompt: unknown): string => {
  const text = (prompt as { template: string }).template;
  return (text.split("$")[0] ?? "").slice(0, 60);
};
const PREFIXES: readonly (readonly [Operation, string])[] = [
  [Operation.Compaction, opening(SUMMARIZE_PROMPT)],
  [Operation.TurnSummary, opening(TURN_SUMMARY_PROMPT)],
  [Operation.Facts, opening(FACT_EXTRACTION_PROMPT)],
  [Operation.Other, opening(TITLE_PROMPT)],
];

/** An operation call is known by the opening words of its prompt inside the system prompt; an agent call by the marker in its instructions. */
export function operationOf(system: string, agentMarker: string): Operation {
  if (system.includes(agentMarker)) {
    return Operation.Generate;
  }
  return PREFIXES.find(([, prefix]) => prefix.length > 20 && system.includes(prefix))?.[0] ?? Operation.Other;
}

export type Settings = { readonly config: SessionConfig; readonly built: boolean };

export function compactionSettings(mode: TriggerMode): Settings {
  const { trigger_tokens, ...sizes } = SIZES;
  const options = { trigger_mode: mode, ...sizes, ...(mode === "every_tokens" ? { trigger_tokens } : {}) };
  const config = SessionConfigSchema.parse({
    operations: {
      title: { enabled: false },
      memory: { enabled: true, operations: { recall: { enabled: false } } },
      compaction: { enabled: true, operations: { context: { options } } },
    },
  });
  return { config, built: true };
}

/** The compact blocks stored for the delegate sessions of a session: each one is a compaction call of a delegate. */
export async function delegateCompactions(env: SessionEnv, sessionId: string): Promise<number> {
  const children = await env.uow.sessions.childrenOf(sessionId);
  let found = 0;
  for (const child of children) {
    found += child.activeTimelineId === null ? 0 : (await env.uow.summaries.revisions(child.id, child.activeTimelineId)).length;
  }
  await env.uow.commit();
  return found;
}

export type Records = {
  /** "compacted" separators on the turns of the timeline. */
  readonly compactions: number;
  /** Stored compact blocks (session_summaries). */
  readonly blocks: number;
  /** Separators that show a block: a branch or a fork reuses one and stores none of its own. */
  readonly shown: number;
  readonly turnSummaries: readonly { readonly turnId: string; readonly content: string }[];
  readonly failures: readonly string[];
  readonly longTurnIds: readonly string[];
  readonly turns: number;
};

export async function recordsOf(env: SessionEnv, sessionId: string, timelineId: string): Promise<Records> {
  const turns = await env.uow.turns.onTimeline(timelineId);
  const messages = await env.uow.messages.ofTurns(turns.map((turn) => turn.id));
  const separators = turns.flatMap((turn) => [...separatorsOfTurn(turn)]);
  const size = new Map<string, number>();
  for (const row of messages) {
    size.set(row.turnId, (size.get(row.turnId) ?? 0) + JSON.stringify(row.message).length / 4);
  }
  const ids = new Set(turns.map((turn) => turn.id));
  const summaries = (await env.uow.summaries.turnSummariesOf(sessionId)).filter((row) => ids.has(row.turnId));
  const blocks = await env.uow.summaries.revisions(sessionId, timelineId);
  await env.uow.commit();
  return {
    compactions: separators.filter((one) => one.kind === SeparatorKind.Compacted).length,
    blocks: blocks.length,
    shown: separators.filter((one) => one.kind === SeparatorKind.Compacted && one.summaryId !== null).length,
    turnSummaries: summaries.map((row) => ({ turnId: row.turnId, content: row.content })),
    failures: messages.flatMap((row) => aiMessageExtensions(row.message, AiSummaryFailedExtension).map((failed) => JSON.stringify(failed).slice(0, 160))),
    longTurnIds: turns.filter((turn) => (size.get(turn.id) ?? 0) > SIZES.long_turn_tokens).map((turn) => turn.id),
    turns: turns.length,
  };
}

export type Check = { readonly name: string; readonly ok: boolean; readonly detail: string };

export type Expect = {
  /** The history passed the trigger, so a compaction has to have happened. */
  readonly compacts: boolean;
  readonly injected?: Operation;
  readonly turnSummaryCalls: number;
  readonly compactionCalls: number;
};

export function recordChecks(records: Records, expect: Expect): readonly Check[] {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string): void => void checks.push({ name, ok, detail });
  if (expect.compacts) {
    check("a compaction happened", records.compactions > 0 && (records.blocks > 0 || records.shown > 0), `${records.compactions} separators (${records.shown} show a block), ${records.blocks} stored blocks`);
    check("the compaction made a model call", expect.compactionCalls > 0, `${expect.compactionCalls} calls`);
  }
  const perTurn = records.turnSummaries.map((row) => row.turnId);
  check("one summary row per turn", new Set(perTurn).size === perTurn.length, `${perTurn.length} rows, ${new Set(perTurn).size} turns`);
  if (expect.injected === undefined) {
    const stored = records.turnSummaries.filter((row) => row.content !== "").length;
    // A running turn that is compacted again takes one more call: it extends the stored summary with the new steps.
    const extensions = Math.max(0, records.blocks - 1);
    check("no content is summarized twice (a call per stored summary, and per later pass of a running turn)", expect.turnSummaryCalls <= Math.min(stored, records.turns) + extensions, `${expect.turnSummaryCalls} calls, ${stored} summaries, ${extensions} later passes, ${records.turns} turns`);
    check("no recorded summary failure", records.failures.length === 0, records.failures.join(" | ") || "none");
  }
  return checks;
}
