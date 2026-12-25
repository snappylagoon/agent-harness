import { AiAgentConfigSchema, AiTurnOutcome, aiAgentConfigOverriddenBy, aiAgentResponseOutputText } from "@agent-harness/agent";
import { usageTotal } from "@agent-harness/agent";
import { AiRole, ContextReferenceKind, HARNESS_IDS, HARNESS_NAME, aiMessageSkills, aiMessageText, deferred } from "@agent-harness/core";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_SESSION_TYPE, MemberKind, isCouncilConversation, referenceSchema, type Reply } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { agentLayerOf, narrowedAgentLayer, sessionConfigOverriddenBy } from "@agent-harness/sessions";
import { outsideOf, snapshotSessionAgent, type SessionEnv } from "@agent-harness/sessions/services";
import { runDetached } from "@agent-harness/storage";

import { councilSkills } from "./CouncilReferences";
import type { IHost } from "./Host";

/** The turn signal aborts inside the heartbeat's unit; the Council cancel opens its own units, so its listeners must run outside that lease flow. */
function leaseFreeSignal(source: AbortSignal): AbortSignal {
  const own = new AbortController();
  source.addEventListener("abort", () => runDetached(() => own.abort(source.reason)), { once: true });
  return own.signal;
}

export function councilTurnWorkflow(host: IHost): NonNullable<SessionEnv["turnWorkflow"]> {
  return async ({ env, session, turn, request, config }) => {
    if (!isCouncilConversation(session)) return null;
    const runner = host.kernel.root.get("councilConversation")?.runner;
    /** The roster lives in the plugin data store, which opens its own unit: the turn unit commits and frees the lease first. */
    const roster = runner === undefined ? undefined : await outsideOf(env.uow, async () => await runner.roster(session.id));
    if (runner === undefined || roster == null) throw new Error("Choose the agents for this Council first.");
    const chair = roster.chair;
    const legacy = session.sessionType === COUNCIL_SESSION_TYPE;
    const binding = chair.kind === MemberKind.Agent ? await snapshotSessionAgent(env, session, chair.agentId, request.caller) : null;
    const layer = agentLayerOf(binding);
    const chairConfig = sessionConfigOverriddenBy(config, layer === null ? null : narrowedAgentLayer(config, layer));
    const harness = chair.harness ?? HARNESS_NAME;
    if (harness !== HARNESS_NAME && (!HARNESS_IDS.some((id) => id === harness) || host.kernel.root.harnessRouter.route(harness).id !== harness)) {
      throw new Error("The selected Council harness is unavailable.");
    }
    const model = chair.model || binding?.definitionSnapshot.definition.model;
    const text = {
      ...(model ? { model } : {}),
      ...(chair.reasoning === undefined ? {} : { reasoning: chair.reasoning }),
    };
    const settings = Object.keys(text).length === 0 ? request.settings
      : aiAgentConfigOverriddenBy(request.settings ?? AiAgentConfigSchema.parse({}), AiAgentConfigSchema.parse({ generation: { text } }));
    const answer = deferred<Reply | null>();
    let completion: Promise<unknown> | undefined;
    let releaseAbort: (() => void) | undefined;
    return {
      binding,
      recordInputBeforePrepare: true,
      ...(legacy ? { runtime: { graph: "chat", harness: null } } : {}),
      config: {
        ...chairConfig,
        harness,
        ...(legacy ? { operations: { ...chairConfig.operations, title: { enabled: true, ...chairConfig.operations?.title } } } : {}),
      },
      settings,
      async prepare(turnSignal, cancel) {
        if (turnSignal.aborted) return null;
        const signal = leaseFreeSignal(turnSignal);
        const message = request.message;
        const focus = typeof message === "string" ? message : aiMessageText(message);
        const selected = typeof message === "string" ? "" : aiMessageSkills(message).map((part) => part.text).join("");
        const prior = (await env.uow.turns.onTimeline(turn.originTimelineId, { throughDepth: turn.depth - 1 })).slice(-3);
        const history = (await env.uow.messages.ofTurns(prior.map((one) => one.id)))
          .filter(({ message: one }) => one.role === AiRole.USER || one.role === AiRole.ASSISTANT)
          .map(({ message: one }) => `${one.role}: ${aiMessageText(one).replace(/<\/?council_result[^>]*>/g, "").trim().slice(0, 900)}`)
          .join("\n\n");
        const context = history.slice(0, COUNCIL_CONTEXT_LIMIT - 3_000);
        const requests = await env.uow.requests.appliedTo(session.id, turn.id);
        const references = requests.flatMap((row) => {
          const stored = row.options["references"];
          return Array.isArray(stored) ? stored.flatMap((entry) => {
            const parsed = referenceSchema.safeParse(entry);
            return parsed.success && parsed.data.kind !== ContextReferenceKind.Skill ? [parsed.data] : [];
          }) : [];
        }).slice(0, 32);
        const skills = councilSkills(env, session.id, chair.skills ?? []);
        await env.uow.commit();

        const ready = deferred<{
          readonly instructions: string;
          readonly note: { readonly name: string; readonly text: string; readonly idle: boolean; readonly always: boolean };
        } | null>();
        completion = runner.runTurn(host.councilPort, { sessionId: session.id, turnId: turn.id, caller: request.caller, focus, context, references, skillInstructions: scrubPatterns(selected).text }, signal, {
          roster,
          execute: async (reports, instructions, chairSignal) => {
            chairSignal.addEventListener("abort", cancel, { once: true });
            releaseAbort = () => chairSignal.removeEventListener("abort", cancel);
            if (chairSignal.aborted) cancel();
            ready.resolve({
              instructions: scrubPatterns([instructions, skills].filter(Boolean).join("\n\n")).text,
              note: { name: "council", text: scrubPatterns(reports).text, idle: false, always: true },
            });
            const reply = await answer.promise;
            if (reply === null) throw new Error("The Council chair did not answer.");
            return reply;
          },
        }).then(() => ready.resolve(null), (error: unknown) => signal.aborted ? ready.resolve(null) : ready.reject(error));
        return await ready.promise;
      },
      async finish(response) {
        releaseAbort?.();
        answer.resolve(response?.status !== AiTurnOutcome.Completed ? null : {
          text: scrubPatterns(aiAgentResponseOutputText(response)).text,
          model: response.model,
          totalTokens: usageTotal(response.usage),
          elapsedMs: response.endedAt.getTime() - response.createdAt.getTime(),
          endedAt: response.endedAt.toISOString(),
          ...(response.spend.costUsd === null ? {} : { costUsd: Number(response.spend.costUsd) }),
        });
        await completion;
      },
    };
  };
}
