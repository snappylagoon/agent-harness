/**
 * The host's operation methods: the runs of a session's operations and starting one by hand. One-line wrappers over
 * `sessions/services/SessionOperationRuns.ts`; the catalogue is `OperationCatalogue.ts` (pure data, no unit of work).
 */

import { getOperationRun, listOperationRuns, runSessionOperation } from "@agent-harness/sessions/services";
import type {
  GetOperationRunInput,
  ListOperationRunsInput,
  ListOperationRunsOutput,
  OperationRunView,
  RunSessionOperationInput,
  RunSessionOperationOutput,
} from "@agent-harness/sessions/services";
import type { MethodsContext } from "./Context";

export async function listOperationRunsOf(ctx: MethodsContext, input: ListOperationRunsInput): Promise<ListOperationRunsOutput> {
  return await ctx.withEnv((env) => listOperationRuns(env, input));
}

export async function getOperationRunOf(ctx: MethodsContext, input: GetOperationRunInput): Promise<OperationRunView> {
  return await ctx.withEnv((env) => getOperationRun(env, input));
}

export async function runSessionOperationOf(ctx: MethodsContext, input: RunSessionOperationInput): Promise<RunSessionOperationOutput> {
  return await ctx.withEnv((env) => runSessionOperation(env, input));
}
