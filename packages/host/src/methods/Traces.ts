
import { buildSessionTrace } from "@agent-harness/plugin-trace";
import type { ISessionTrace, TraceArchive } from "@agent-harness/plugin-trace";
import type { AiCaller } from "@agent-harness/core";
import { SessionAction, SessionRefused, getTurnTrace, loadSession, openTurnTrace } from "@agent-harness/sessions/services";
import type { GetTurnTraceInput, GetTurnTraceOutput, StreamTurnTraceInput, TraceLine } from "@agent-harness/sessions/services";
import type { OpsHost } from "./Context";

export type BuildSessionTraceInput = { readonly caller: AiCaller; readonly sessionId: string };

export async function hostGetTurnTrace(host: OpsHost, input: GetTurnTraceInput): Promise<GetTurnTraceOutput> {
  return await host.withEnv((env) => getTurnTrace(env, input));
}

export async function* hostStreamTurnTrace(host: OpsHost, input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined> {
  yield* await host.withEnv(env => openTurnTrace(env, input));
}

export async function hostBuildSessionTrace(host: OpsHost, input: BuildSessionTraceInput): Promise<ISessionTrace> {
  const archive = host.kernel.root.get("traceArchive" as never) as TraceArchive | undefined;
  return await host.withEnv(async (env) => {
    await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
    if (env.trace === null) {
      throw new SessionRefused("trace_not_configured", "this deployment keeps no session traces");
    }
    return await buildSessionTrace({ env, caller: input.caller, provenanceOf: (turnId) => archive?.read(turnId) ?? [] }, input.sessionId);
  });
}
