import { OPERATIONS, OPERATION_IDS } from "@agent-harness/core";
import type { Script } from "@agent-harness/client-sdk/testing";

// One row per command: what it asks the server (the method and its params in wire spelling), what a person reads, and the JSON a script gets.
export type Row = {
  readonly name: string;
  readonly argv: readonly string[];
  readonly script: Script;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly human: readonly string[];
  readonly json: Record<string, unknown>;
  /** Exit code the human run must give (default 0). */
  readonly code?: number;
  /** Lines fed to the prompt or standard input. */
  readonly stdin?: readonly string[];
  /** Extra environment of the run. */
  readonly env?: Readonly<Record<string, string>>;
  /** A destructive row declined at the confirm prompt: no call is made. */
  readonly declined?: boolean;
};

export const session = { id: "ses_1", agentRef: "default", sessionType: "chat", title: "Plan", state: "active", createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z", ownerId: "u1", tenant: "default" };
export const file = { id: "fil_1", sessionId: "ses_1", name: "report.pdf", mediaType: "application/pdf", bytes: 2048, sha256: "ab", ingestState: "ready", ingestError: null, unitCount: 3, extractor: "pdf", createdAt: "2026-12-02T09:00:00.000Z" };
export const OP = OPERATIONS[OPERATION_IDS[0]!];
export const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
export const run = { id: "run_1", sessionId: "ses_1", timelineId: "tl_1", turnId: null, aspect: OP.aspect, operation: OP.id, trigger: "manual", status: "ok", skipReason: null, decidedBy: "executor", startedAt: "2026-12-02T09:00:00.000Z", finishedAt: null, attemptCount: 1, usage, costUsd: "0.0001" };
export const fact = { id: "mem_1", sessionId: "ses_1", kind: "fact", statement: "likes tea", tags: ["drink"], origin: "manual", supersededBy: null, createdAt: "2026-12-02T09:00:00.000Z" };
