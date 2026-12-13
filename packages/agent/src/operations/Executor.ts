import type { AiCallError, EndpointKind, OperationId, AiPrompt } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { ExecutorSettings } from "../records/Settings";
import type { HistoryItem } from "./History";

/**
 * An executor: the thing that answers one entry of an operation's chain. A chat executor is a text model; a decision model
 * (`decision`), a reranker or an embeddings model are others. `runOperation` knows only this interface: the executors
 * themselves are given to it as a map by endpoint, so a test uses a fake decider and production wires `chat` alone
 * (`IMPLEMENTED_ENDPOINTS`).
 */

/** The prompt an operation runs with: the table's id, the text that replaces the built-in (if any), the guidance (if only that), and a version. */
export type ResolvedPrompt = {
  readonly id: string;
  /** The setting's or the source's whole prompt; undefined means the built-in. */
  readonly text: AiPrompt | string | undefined;
  /** Background the operation is told, when the setting is only guidance. */
  readonly guidance: string | undefined;
  /** The prompt's version when it has one, else a short digest of its text (empty for the built-in). */
  readonly version: string;
};

/** What one attempt is asked. */
export type ExecutorCall<I> = {
  readonly operation: OperationId;
  readonly endpoint: EndpointKind;
  /** The model the entry runs on (`inherit` resolved). */
  readonly model: string;
  readonly executor: ExecutorSettings;
  readonly prompt: ResolvedPrompt;
  /** The typed option values in force. */
  readonly options: Readonly<Record<string, unknown>>;
  readonly input: I;
  /** What the operation did before, bounded; for the side call only, never the main chat's request. */
  readonly history: readonly HistoryItem[];
  /** Aborted on a timeout or when the turn is canceled. */
  readonly signal: AbortSignal;
};

/** What an executor answered. */
export type ExecutorAnswer<V> = {
  readonly value: V;
  readonly usage?: AiUsage;
  /** 0 to 1; absent for an executor that has none (a chat model that was not asked). */
  readonly confidence?: number | null;
  readonly provider?: string | null;
  readonly generationId?: string | null;
  /** The cost in USD when the executor knows it. */
  readonly cost?: number;
  /** The input features worth keeping for replay (the question kind, labels, a bounded text; a rerank query and candidate names). The run bounds and redacts them. */
  readonly features?: unknown;
  /**
   * Set by an executor that settled part of the question and left the rest: the input the NEXT executor is given instead of the
   * operation's own (a reranker leaves the uncertain band), and how to join that executor's value to this one's picks.
   * Used only when this answer did not decide.
   */
  readonly handover?: { readonly input: unknown; merge?(value: V): V };
  /**
   * Set by a wrapper that read the answer and refuses to let it decide (a decision model on a permission check may only allow): the
   * run records the attempt as failed with this reason, but KEEPS the answer's usage, cost, confidence and features, so what the
   * call spent and what it said are not lost. The next executor decides.
   */
  readonly rejected?: string;
};

export interface IOperationExecutor<I = unknown, V = unknown> {
  run(call: ExecutorCall<I>): Promise<ExecutorAnswer<V> | AiCallError>;
}

/** The executors a run may use, by endpoint. */
export type ExecutorMap = Partial<Readonly<Record<EndpointKind, IOperationExecutor<never, unknown>>>>;
