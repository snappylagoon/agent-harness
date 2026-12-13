import { KEEP_RECENT_TURNS, SUMMARIZE_OVER_TOKENS } from "@agent-harness/agent/default/Defaults";
import { HistoryStrategy, SessionConfigSchema, SessionRuntimeSchema } from "./records/Settings";
import type { SessionConfig, SessionRuntime } from "./records/Settings";

/**
 * The session types a deployment starts with: `chat`, `evaluation` and `operation`, as plain data.
 *
 * A session type says how its sessions run an agent (its `SessionRuntime`: the session graph and, optionally, the harness)
 * and the settings every session of it starts from. These are the definitions; `services/SessionSeed.seedSessionTypes`
 * writes them, and `scripts/seeds/SeedSessionTypes.ts` runs that against a database. The probe uses the same data, so what
 * it shows is what a deployment gets.
 *
 * | | `chat` | `evaluation` | `operation` |
 * |---|---|---|---|
 * | session graph | `chat` | `evaluation` | `operation` |
 * | history (`operations.summaries`) | summarise past 120k tokens, keep 2 turns | a window of 32k tokens | every earlier turn, untrimmed |
 * | title (`operations.title`) | on | off | off |
 * | memory (`operations.memory`) | on, the four default kinds, recalled into each turn | off | off |
 * | feedback | collected | not collected | collected |
 * | temperature | the agent's own | 0 | the agent's own |
 * | limits | no step limit (the agent's other limits apply) | 50 turns, 5 USD | none |
 */

export type SessionTypeDefinition = {
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly runtime: SessionRuntime;
  readonly config: SessionConfig;
  /**
   * The settings the seed wrote before, oldest first: a type still at one of them is moved to `config` (a new version), one
   * someone changed is left as it is.
   */
  readonly supersedes: readonly SessionConfig[];
};

export function sessionTypeDefinition(
  init: Pick<SessionTypeDefinition, "code" | "name" | "description" | "runtime" | "config"> &
    Partial<Pick<SessionTypeDefinition, "supersedes">>,
): SessionTypeDefinition {
  return { supersedes: [], ...init };
}

export const CHAT: SessionTypeDefinition = sessionTypeDefinition({
  code: "chat",
  name: "Chat",
  description: "A conversation a person has: its history is summarised as it grows, it is titled, and it remembers.",
  runtime: SessionRuntimeSchema.parse({ graph: "chat" }),
  config: SessionConfigSchema.parse({
    agent: { budget: { maxSteps: null } },
    operations: {
      title: { enabled: true },
      memory: { enabled: true, operations: { recall: { enabled: true, options: { sources: "session" } } } },
      summaries: { enabled: true, options: { strategy: HistoryStrategy.Summarize, summarize_over_tokens: SUMMARIZE_OVER_TOKENS, keep_recent_turns: KEEP_RECENT_TURNS } },
    },
    feedback: { collect: true },
  }),
});

export const EVALUATION: SessionTypeDefinition = sessionTypeDefinition({
  code: "evaluation",
  name: "Evaluation",
  description: "A conversation replayed for a judge: a window of history, no temperature, bounded in turns and cost.",
  runtime: SessionRuntimeSchema.parse({ graph: "evaluation" }),
  config: SessionConfigSchema.parse({
    agent: { generation: { text: { temperature: 0.0 } } },
    operations: { summaries: { options: { strategy: HistoryStrategy.Window, window_tokens: 32_000 } } },
    feedback: { collect: false },
    limits: { maxTurns: 50, maxCostUsd: 5.0 },
  }),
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
