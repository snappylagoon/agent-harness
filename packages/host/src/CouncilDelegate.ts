import { AiAgent, AiTurnOutcome, BuiltinTool, DEFAULT_MAX_RUNNING_DELEGATES, INHERIT_MODEL, aiAgentResponseOutputText, builtinTools } from "@agent-harness/agent";
import { MemberKind, type CouncilInvocation, type Reply } from "@agent-harness/plugin-council";
import { SessionAction, SessionDelegateRunner, executeTurn, loadSession, sessionConfigOf, startTurn, type SessionEnv } from "@agent-harness/sessions/services";

import type { IHost } from "./Host";

/** A closed local tool surface: no shell, network, plugin tools, lazy catalog, or further delegates. */
const COUNCIL_READ_TOOLS = [BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep] as const;
const COUNCIL_MAX_STEPS = 24;
const COUNCIL_MAX_SECONDS = 120;

/** Run one catalog member as an inspectable child, returning its answer only to the Council owner. */
export async function invokeCouncilDelegate(host: IHost, input: CouncilInvocation): Promise<Reply> {
  if (input.member.kind !== MemberKind.Agent) throw new Error("Council delegate requires an agent member");
  input.signal.throwIfAborted();
  const member = input.member;
  // Resolve the parent's authorized workspace before opening the execution unit (the host refreshes bindings here).
  const workspace = await host.sessionWorkspace({ caller: input.origin.caller, sessionId: input.origin.sessionId });
  if (workspace.path === null || !workspace.exists) throw new Error("Council agents require an existing authorized workspace");
  const runtime = builtinTools(workspace.path, { tools: COUNCIL_READ_TOOLS });
  try {
    return await host.withEnv(async (env) => {
      const validateInUnit = async (unitEnv: SessionEnv): Promise<void> => {
        input.signal.throwIfAborted();
        const parent = await loadSession(unitEnv, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
        if (parent.tenant !== host.tenant || parent.activeTimelineId !== input.origin.timelineId) throw new Error("Council origin is no longer active");
        if (input.origin.turnId !== null) {
          const turn = await unitEnv.uow.turns.get(input.origin.turnId);
          if (turn === null || turn.sessionId !== parent.id || turn.originTimelineId !== input.origin.timelineId) throw new Error("Council origin turn is outside its session timeline");
        }
      };
      await validateInUnit(env);
      if (env.agents === null || env.agentCatalog == null) throw new Error("Council agents require the catalog session runtime");
      const parent = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
      const config = await sessionConfigOf(env, parent);
      // No delegate lifecycle: Council owns settlement and delivery, so no member creates an issue or delivers a job result.
      const runner = new SessionDelegateRunner({ ...env, delegateLifecycle: null }, { startTurn, executeTurn }, parent.id, input.origin.turnId, null, config.agent?.permissions ?? {}, undefined, {
        runtime,
        tools: COUNCIL_READ_TOOLS,
        permissions: {},
        validate: () => validateInUnit(env),
        validateInUnit,
      });
      const result = await runner.run({
        delegate: {
          name: member.agentId,
          description: "",
          agentId: member.agentId,
          // CatalogDelegateSource replaces this placeholder with the selected catalog binding.
          agent: new AiAgent(member.agentId, { model: member.model ?? parent.labels.model ?? INHERIT_MODEL, tools: [] }),
          maxRunning: config.limits?.maxRunningDelegates ?? DEFAULT_MAX_RUNNING_DELEGATES,
        },
        task: input.prompt,
        callId: input.runId,
        caller: input.origin.caller,
        approver: null,
        signal: input.signal,
        instructions: input.instructions,
        ...(member.model === undefined ? {} : { model: member.model }),
        budget: { maxSteps: COUNCIL_MAX_STEPS, maxSeconds: COUNCIL_MAX_SECONDS },
      });
      input.signal.throwIfAborted();
      if (result.response.status !== AiTurnOutcome.Completed) throw new Error(`Council agent ended with ${result.response.status}`);
      if (result.childSessionId == null) throw new Error("Council agent returned no child session");
      const cost = result.response.spend.costUsd;
      return { text: aiAgentResponseOutputText(result.response), childSessionId: result.childSessionId, ...(cost === null ? {} : { costUsd: Number(cost) }) };
    });
  } finally {
    await runtime.aclose();
  }
}
