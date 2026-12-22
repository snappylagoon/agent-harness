import { ASK_USER_QUESTION, AiAgent, AiAskInputInvalid, AiToolAccess, AiToolUnion, AiTurnOutcome, BuiltinTool, DEFAULT_MAX_RUNNING_DELEGATES, HostedTool, INHERIT_MODEL, aiAgentResponseOutputText, askUserQuestion, askUserQuestionSpec, builtinTools } from "@agent-harness/agent";
import { usageTotal } from "@agent-harness/agent/records/Usage";
import { DEFAULT_PROJECT_AGENT, HARNESS_IDS, HARNESS_NAME, ISSUE_READ, canonicalAgentId, sessionIdOfConversation } from "@agent-harness/core";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";
import { isCouncilConversation, CouncilRunMode, MemberKind, councilMemberTools, type CouncilInvocation, type CouncilOrigin, type Reply } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { SessionAction, SessionDelegateRunner, executeTurn, loadSession, sessionConfigOf, startTurn, type SessionEnv } from "@agent-harness/sessions/services";

import type { IHost } from "./Host";
import { loadBinding } from "./ProjectBinding";

export async function invokeCouncilDelegate(
  host: IHost,
  input: CouncilInvocation,
  prepare?: (parent: CouncilOrigin) => Promise<string>,
): Promise<Reply> {
  input.signal.throwIfAborted();
  const member = input.member;
  const origin = input.parent ?? input.origin;
  const conversation = input.mode === CouncilRunMode.Conversation;
  const harness = member.harness ?? HARNESS_NAME;
  const native = harness !== HARNESS_NAME;
  if (native) {
    if (!HARNESS_IDS.some((id) => id === harness) || host.kernel.root.harnessRouter.route(harness).id !== harness) {
      throw new Error("The selected Council harness is unavailable.");
    }
  }
  // A member is a generic sub-agent run: the Assistant toolset, skills and permission layer, unless it is read only.
  // The chair and read only members run inside a confined tool boundary; native harnesses run their own tools.
  const chair = prepare !== undefined;
  const readOnly = chair || (input.readOnly ?? false);
  const confined = !native && readOnly;
  const requestedTools = !confined || (chair && member.kind === MemberKind.Model) ? [] : councilMemberTools(true) ?? [];
  const workspace = requestedTools.length === 0 ? null : await host.sessionWorkspace({ caller: input.origin.caller, sessionId: origin.sessionId });
  const path = workspace?.exists ? workspace.path : null;
  if (workspace !== null && path === null && !conversation) throw new Error("Council workspace tools require an existing authorized workspace");
  const tools = path === null ? [] : requestedTools;
  const folders = path === null ? [] : await host.withReadEnv(async (env) => {
    const parent = await loadSession(env, origin.sessionId, origin.caller, { action: SessionAction.Run });
    if (parent.tenant !== host.tenant || parent.activeTimelineId !== origin.timelineId) throw new Error("Council origin is no longer active");
    const binding = await loadBinding(env.uow, parent);
    return binding?.repos.flatMap(({ path, access, worktree }) => [
      { path, access }, ...(worktree == null ? [] : [{ path: worktree, access }]),
    ]) ?? [];
  }, "council.workspace");
  const files = path === null ? new AiToolUnion([]) : builtinTools(path, { tools: [BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep].filter((tool) => tools.some((name) => name === tool)), folders: () => folders });
  const catalogId = member.kind === MemberKind.Agent ? canonicalAgentId(member.agentId) : (native || confined ? null : DEFAULT_PROJECT_AGENT);
  const name = catalogId ?? (prepare === undefined ? "council-member" : "council-chair");
  const ask = native ? undefined : input.ask;
  const runtime = ask === undefined ? files : new AiToolUnion([files, new HostedTool({ ...askUserQuestionSpec(), location: "local" }, async (args, _caller, { callId, conversationId, signal }) => {
    let form;
    try {
      form = askUserQuestion({ input: args, callId, toolUseId: callId });
    } catch (error) {
      if (error instanceof AiAskInputInvalid) return error.error;
      throw error;
    }
    const { afterTurnId, model } = await host.withReadEnv(async (env) => {
      await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
      const childId = conversationId === null ? null : sessionIdOfConversation(conversationId);
      const child = childId === null ? null : await env.uow.sessions.get(childId);
      const model = child?.activeTimelineId == null ? null : (await env.uow.turns.tailOfTimeline(child.activeTimelineId, 1))[0]?.model;
      return {
        model: model ?? child?.labels.model ?? member.model ?? null,
        afterTurnId: conversation ? input.origin.turnId : (await env.uow.turns.tailOfTimeline(input.origin.timelineId, 1))[0]?.id ?? null,
      };
    }, "council.question.anchor");
    const scrub = (text: string) => scrubPatterns(text).text;
    return scrub(await ask({
      ...form, title: scrub(form.title), description: scrub(form.description),
      questions: form.questions.map((question) => ({
        ...question, title: scrub(question.title), description: scrub(question.description),
        options: question.options.map((option) => ({ ...option, title: scrub(option.title), description: scrub(option.description) })),
        ...(question.params === undefined ? {} : { params: {
          ...question.params,
          ...(question.params.title === undefined ? {} : { title: scrub(question.params.title) }),
          ...(question.params.default_path === undefined ? {} : { default_path: scrub(question.params.default_path) }),
        } }),
      })),
    }, model, afterTurnId, signal));
  }, null)]);
  try {
    return await host.withEnv(async (env) => {
      const validateInUnit = async (unitEnv: SessionEnv): Promise<void> => {
        input.signal.throwIfAborted();
        const parent = await loadSession(unitEnv, origin.sessionId, origin.caller, { action: SessionAction.Run });
        if (parent.tenant !== host.tenant || parent.activeTimelineId !== origin.timelineId) throw new Error("Council origin is no longer active");
        if (conversation && (!isCouncilConversation(parent) || origin.turnId === null)) throw new Error("Council agents require an active Council turn.");
        if (input.parent !== undefined && parent.parentSessionId !== input.origin.sessionId) throw new Error("Council chair is outside its originating chat.");
        if (origin.turnId !== null) {
          const turn = await unitEnv.uow.turns.get(origin.turnId);
          if (turn === null || turn.sessionId !== parent.id || turn.originTimelineId !== origin.timelineId) throw new Error("Council origin turn is outside its session timeline");
        }
      };
      await validateInUnit(env);
      if (((native || catalogId !== null) && env.agents === null) || (catalogId !== null && env.agentCatalog == null)) throw new Error("Council agents require the host session runtime");
      const parent = await loadSession(env, origin.sessionId, origin.caller, { action: SessionAction.Run });
      const config = await sessionConfigOf(env, parent);
      const board = confined && catalogId !== null && await env.uow.sessionProjects.get(parent.id) !== null
        ? new RegistryToolRuntime(host.kernel.root, [ISSUE_READ], AiToolAccess.Read)
        : null;
      const callId = input.callId ?? input.runId;
      const delegateEnv: SessionEnv = {
        ...env,
        agents: env.agents === null ? null : { agentFor: (session, config, options) => env.agents!.agentFor(session, config, { ...options, personalityResolved: true }) },
        delegateLifecycle: null,
        turnWorkflow: async ({ session, turn, request }) => {
          if (session.parentSessionId !== parent.id || session.parentCallId !== callId) return null;
          return {
            prepare: async () => {
              if (prepare === undefined) return {};
              if (session.activeTimelineId === null) throw new Error("The Council chair has no active timeline.");
              const reports = await prepare({ sessionId: session.id, timelineId: session.activeTimelineId, turnId: turn.id, caller: request.caller });
              return { note: { name: "council", text: reports, idle: false, always: true } };
            },
            finish: async () => {},
          };
        },
      };
      const runner = new SessionDelegateRunner(delegateEnv, { startTurn, executeTurn }, parent.id, origin.turnId, null, config.agent?.permissions ?? {}, undefined, !confined ? undefined : {
        runtime: board === null ? runtime : new AiToolUnion([runtime, board]),
        tools: [...tools, ...(board === null ? [] : [ISSUE_READ]), ...(ask === undefined ? [] : [ASK_USER_QUESTION])],
        skills: catalogId !== null,
        clientQuestions: false,
        permissions: {},
        validate: () => validateInUnit(env),
        validateInUnit,
      }, harness);
      const modelOverride = member.model || undefined;
      const result = await runner.run({
        delegate: {
          name,
          description: "",
          ...(catalogId === null ? {} : { agentId: catalogId }),
          agent: new AiAgent(name, { model: modelOverride ?? parent.labels.model ?? INHERIT_MODEL, client: host.client, tools: [] }),
          maxRunning: config.limits?.maxRunningDelegates ?? DEFAULT_MAX_RUNNING_DELEGATES,
        },
        task: input.prompt,
        callId,
        ...(input.onSession === undefined ? {} : { onSession: input.onSession }),
        caller: input.origin.caller,
        approver: null,
        signal: input.signal,
        instructions: input.instructions,
        ...(modelOverride === undefined ? {} : { model: modelOverride }),
        ...(member.reasoning === undefined ? {} : { reasoning: member.reasoning }),
        budget: input.wrapUpSeconds === undefined ? {} : { wrapUpSeconds: input.wrapUpSeconds },
      });
      input.signal.throwIfAborted();
      if (result.response.status !== AiTurnOutcome.Completed) throw new Error(`Council agent ended with ${result.response.status}`);
      if (result.childSessionId == null) throw new Error("Council agent returned no child session");
      const { response, childSessionId } = result;
      const cost = response.spend.costUsd;
      return {
        text: aiAgentResponseOutputText(response),
        childSessionId,
        model: response.model,
        totalTokens: usageTotal(response.usage),
        elapsedMs: response.endedAt.getTime() - response.createdAt.getTime(),
        endedAt: response.endedAt.toISOString(),
        ...(cost === null ? {} : { costUsd: Number(cost) }),
      };
    });
  } finally {
    await runtime.aclose();
  }
}
