
import { getOperationRun, listOperationRuns, runSessionOperationApart } from "@agent-harness/sessions/services";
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
  return await runSessionOperationApart((work) => ctx.withEnv(work), input);
}
