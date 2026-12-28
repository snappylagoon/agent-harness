import { KEEP_RECENT_TURNS } from "@agent-harness/agent/default/Defaults";
import { TRIGGER_MODE } from "@agent-harness/core";
import { HistoryStrategy, SessionConfigSchema, SessionRuntimeSchema } from "./records/Settings";
import type { SessionConfig, SessionRuntime } from "./records/Settings";


export type SessionTypeDefinition = {
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly runtime: SessionRuntime;
  readonly config: SessionConfig;
  readonly supersedes: readonly SessionConfig[];
};

export function sessionTypeDefinition(
  init: Pick<SessionTypeDefinition, "code" | "name" | "description" | "runtime" | "config"> &
    Partial<Pick<SessionTypeDefinition, "supersedes">>,
): SessionTypeDefinition {
  return { supersedes: [], ...init };
}

const chatDefaults = {
  agent: { budget: { maxSteps: null } },
  operations: {
    title: { enabled: true },
    memory: { enabled: true, operations: { recall: { enabled: true, options: { sources: "session" } } } },
    summaries: { enabled: true },
    // The loop still needs `strategy` to build the chat's summary node.
    compaction: { options: { strategy: HistoryStrategy.Summarize } },
  },
  feedback: { collect: true },
};

/** The chat seed before `keep_recent_turns` (the default) left it. */
const chatSeedWithKeptTurns = {
  ...chatDefaults,
  operations: {
    ...chatDefaults.operations,
    compaction: { options: { strategy: HistoryStrategy.Summarize, keep_recent_turns: KEEP_RECENT_TURNS } },
  },
};

export const CHAT: SessionTypeDefinition = sessionTypeDefinition({
  code: "chat",
  name: "Chat",
  description: "A conversation a person has: its history is summarised as it grows, it is titled, and it remembers.",
  runtime: SessionRuntimeSchema.parse({ graph: "chat" }),
  config: SessionConfigSchema.parse(chatDefaults),
  supersedes: [
    SessionConfigSchema.parse(chatSeedWithKeptTurns),
    SessionConfigSchema.parse({
      ...chatSeedWithKeptTurns,
      operations: {
        ...chatSeedWithKeptTurns.operations,
        compaction: { options: { ...chatSeedWithKeptTurns.operations.compaction.options, summarize_over_tokens: 120_000 } },
      },
    }),
  ],
});

const evaluationDefaults = {
  agent: { generation: { text: { temperature: 0.0 } } },
  operations: { compaction: { options: { strategy: HistoryStrategy.Window, window_tokens: 32_000 } } },
  feedback: { collect: false },
  limits: { maxTurns: 50, maxCostUsd: 5.0 },
};

export const EVALUATION: SessionTypeDefinition = sessionTypeDefinition({
  code: "evaluation",
  name: "Evaluation",
  description: "A conversation replayed for a judge: a window of history, no temperature, bounded in turns and cost.",
  runtime: SessionRuntimeSchema.parse({ graph: "evaluation" }),
  // `strategy` and `window_tokens` hold the behaviour until the loop reads the trigger.
  config: SessionConfigSchema.parse({
    ...evaluationDefaults,
    operations: {
      compaction: { options: { ...evaluationDefaults.operations.compaction.options, trigger_mode: TRIGGER_MODE.EveryTokens, trigger_tokens: 32_000 } },
    },
  }),
  supersedes: [SessionConfigSchema.parse(evaluationDefaults)],
});

export const OPERATION: SessionTypeDefinition = sessionTypeDefinition({
  code: "operation",
  name: "Operation",
  description: "A session run by the platform, like a platform run: a follow-up sees the earlier turns whole; no title or memory.",
  runtime: SessionRuntimeSchema.parse({ graph: "operation" }),
  config: SessionConfigSchema.parse({
    feedback: { collect: true },
  }),
});

export const SESSION_TYPES: readonly SessionTypeDefinition[] = [CHAT, EVALUATION, OPERATION];
