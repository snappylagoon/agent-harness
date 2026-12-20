import type { AiCallError, EndpointKind, OperationId, AiPrompt } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { ExecutorSettings } from "../records/Settings";
import type { HistoryItem } from "./History";


export type ResolvedPrompt = {
  readonly id: string;
  readonly text: AiPrompt | string | undefined;
  readonly guidance: string | undefined;
  readonly version: string;
};

export type ExecutorCall<I> = {
  readonly operation: OperationId;
  readonly endpoint: EndpointKind;
  readonly model: string;
  readonly executor: ExecutorSettings;
  readonly prompt: ResolvedPrompt;
  readonly options: Readonly<Record<string, unknown>>;
  readonly input: I;
  readonly history: readonly HistoryItem[];
  readonly signal: AbortSignal;
};

export type ExecutorAnswer<V> = {
  readonly value: V;
  readonly usage?: AiUsage;
  readonly confidence?: number | null;
  readonly provider?: string | null;
  readonly generationId?: string | null;
  readonly cost?: number;
  readonly features?: unknown;
  readonly handover?: { readonly input: unknown; merge?(value: V): V };
  readonly rejected?: string;
};

export interface IOperationExecutor<I = unknown, V = unknown> {
  run(call: ExecutorCall<I>): Promise<ExecutorAnswer<V> | AiCallError>;
}

export type ExecutorMap = Partial<Readonly<Record<EndpointKind, IOperationExecutor<never, unknown>>>>;
