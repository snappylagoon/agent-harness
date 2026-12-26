import { z } from "zod";

export const SubAgentSelectionSource = { Override: "override", Inherited: "inherited", Default: "default", Unknown: "unknown" } as const;
export type SubAgentSelectionSource = (typeof SubAgentSelectionSource)[keyof typeof SubAgentSelectionSource];

export const SubAgentExecutionSource = { Unknown: "unknown", ResolvedSettings: "resolved_settings", ResultContext: "result_context", DispatchedRequest: "dispatched_request" } as const;
export type SubAgentExecutionSource = (typeof SubAgentExecutionSource)[keyof typeof SubAgentExecutionSource];

const selection = z.object({ model: z.string().nullable(), reasoning: z.string().nullable() });
export const SubAgentEffectiveExecution = z.discriminatedUnion("source", [
  z.object({ source: z.literal(SubAgentExecutionSource.Unknown), model: z.null(), reasoning: z.null() }),
  selection.extend({ source: z.literal(SubAgentExecutionSource.ResolvedSettings) }),
  selection.extend({ source: z.literal(SubAgentExecutionSource.ResultContext) }),
  selection.extend({ source: z.literal(SubAgentExecutionSource.DispatchedRequest) }),
]);

export const SubAgentExecution = z.object({
  harness: z.string().optional(),
  requested: selection,
  model_source: z.enum(SubAgentSelectionSource),
  reasoning_source: z.enum(SubAgentSelectionSource),
  effective: SubAgentEffectiveExecution,
});

/** Sources identify settings or the canonical dispatched request, never provider-observed execution. */
export type SubAgentExecutionDetails = {
  readonly harness?: string;
  readonly requested: { readonly model: string | null; readonly reasoning: string | null };
  readonly modelSource: SubAgentSelectionSource;
  readonly reasoningSource: SubAgentSelectionSource;
  readonly effective: z.infer<typeof SubAgentEffectiveExecution>;
};

export const SubAgentExecutionMetadata = { Request: "subagent_execution_request", Result: "subagent_execution_result" } as const;
