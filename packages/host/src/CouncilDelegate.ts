import { AiAgent, AiToolErrorKind, AiToolUnion, AiTurnOutcome, DEFAULT_MAX_RUNNING_DELEGATES, HostedTool, INHERIT_MODEL, aiAgentResponseOutputText, aiToolError, builtinTools } from "@agent-harness/agent";
import { AiErrorCode, ASK_PARENT } from "@agent-harness/core";
import { MemberKind, memberTools, usesDelegate, type CouncilInvocation, type Reply } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { delegateTalkToolSpecs } from "@agent-harness/sessions";
import { SessionAction, SessionDelegateRunner, executeTurn, loadSession, sessionConfigOf, startTurn, type SessionEnv } from "@agent-harness/sessions/services";

import type { IHost } from "./Host";

const COUNCIL_MAX_STEPS = 24;
const COUNCIL_MAX_SECONDS = 120;

export async function invokeCouncilDelegate(host: IHost, input: CouncilInvocation): Promise<Reply> {
  if (!usesDelegate(input.member)) throw new Error("Council delegate requires an agent or workspace tools");
  input.signal.throwIfAborted();
  const member = input.member;
  const tools = memberTools(member);
  const workspace = tools.length === 0 ? null : await host.sessionWorkspace({ caller: input.origin.caller, sessionId: input.origin.sessionId });
  if (workspace !== null && (workspace.path === null || !workspace.exists)) throw new Error("Council workspace tools require an existing authorized workspace");
  const files = workspace?.path == null ? new AiToolUnion([]) : builtinTools(workspace.path, { tools });
  const catalogId = member.kind === MemberKind.Agent ? member.agentId : null;
  const name = catalogId ?? "council-member";
  const ask = input.ask;
  const runtime = ask === undefined ? files : new AiToolUnion([files, new HostedTool(delegateTalkToolSpecs(COUNCIL_MAX_SECONDS)[ASK_PARENT]!, async ({ text }, _caller, { signal }) => {
    if (typeof text !== "string" || text.trim() === "" || text.length > 8_000) {
      return aiToolError(AiToolErrorKind.Input, AiErrorCode.InvalidInput, "Enter a question for the person who started the council.", false);
    }
    const afterTurnId = await host.withReadEnv(async (env) => {
      await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
      return (await env.uow.turns.tailOfTimeline(input.origin.timelineId, 1))[0]?.id ?? null;
    }, "council.question.anchor");
    return scrubPatterns(await ask(scrubPatterns(text).text, afterTurnId, signal)).text;
  })]);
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
      if (catalogId !== null && (env.agents === null || env.agentCatalog == null)) throw new Error("Council agents require the catalog session runtime");
      const parent = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
      const config = await sessionConfigOf(env, parent);
      const runner = new SessionDelegateRunner({ ...env, delegateLifecycle: null }, { startTurn, executeTurn }, parent.id, input.origin.turnId, null, config.agent?.permissions ?? {}, undefined, {
        runtime,
        tools: ask === undefined ? tools : [...tools, ASK_PARENT],
        permissions: {},
        validate: () => validateInUnit(env),
        validateInUnit,
      });
      const result = await runner.run({
        delegate: {
          name,
          description: "",
          ...(catalogId === null ? {} : { agentId: catalogId }),
          agent: new AiAgent(name, { model: member.model ?? parent.labels.model ?? INHERIT_MODEL, client: host.client, tools: [] }),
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
