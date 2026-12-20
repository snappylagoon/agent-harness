import { aiMessageText, ContextReferenceKind, isAiCallError, TurnTrigger } from "@agent-harness/core";
import { usageTotal } from "@agent-harness/agent/records/Usage";
import { PluginCapability, requireCapability } from "@agent-harness/kernel";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_ID, usesDelegate } from "@agent-harness/plugin-council";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { loadSession, SessionAction } from "@agent-harness/sessions/services";

import { invokeCouncilDelegate } from "./CouncilDelegate";
import { councilFiles, councilSkills } from "./CouncilReferences";
import type { IHost } from "./Host";

const MAX_TURNS = 12;

function safeText(value: string): string {
  return value.replace(/<(?=\/?[A-Za-z_!?])/g, "&lt;");
}

export function councilPort(host: IHost, defaultModel?: string): CouncilPort {
  const guard = () => host.kernel.lookupGuard(COUNCIL_ID);
  return {
    async prepare(input) {
      requireCapability(guard(), PluginCapability.InvokeModels);
      const brief = await host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
        if (session.tenant !== host.tenant) throw new Error("Council belongs to another tenant.");
        const timelineId = session.activeTimelineId;
        if (timelineId === null) throw new Error("Open a chat before starting Council.");
        const turns = await env.uow.turns.tailOfTimeline(timelineId, MAX_TURNS);
        const last = input.turnId === undefined ? turns.at(-1) : await env.uow.turns.get(input.turnId);
        if (input.turnId !== undefined && (last == null || last.sessionId !== session.id || last.originTimelineId !== timelineId)) {
          throw new Error("Council turn is outside its active timeline.");
        }
        const model = session.labels.model?.trim() || [...turns].reverse().find((turn) => turn.model !== null)?.model || defaultModel || null;
        const skills = input.references?.filter((one) => one.kind === ContextReferenceKind.Skill).map((one) => one.id) ?? [];
        const context = (input.context ?? "") + councilSkills(env, session.id, skills, input.focus);
        return {
          model,
          sessionType: session.sessionType,
          context: context.slice(0, COUNCIL_CONTEXT_LIMIT),
          origin: { sessionId: session.id, timelineId, turnId: last?.id ?? null, caller: input.caller },
        };
      }, "council.prepare");
      const files = await councilFiles(host, input, input.references ?? [], COUNCIL_CONTEXT_LIMIT - brief.context.length);
      return { ...brief, context: scrubPatterns(brief.context + files).text };
    },
    async invoke(input) {
      const { member, signal } = input;
      signal.throwIfAborted();
      const skills = await host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
        if (session.tenant !== host.tenant) throw new Error("Council belongs to another tenant.");
        return councilSkills(env, session.id, member.skills ?? []);
      }, "council.invoke.authorize");
      const prompt = scrubPatterns(input.prompt + skills).text;
      const instructions = scrubPatterns([member.systemPrompt, input.instructions].filter(Boolean).join("\n\n")).text;
      if (usesDelegate(member)) {
        requireCapability(guard(), PluginCapability.SpawnDelegates);
        const reply = await invokeCouncilDelegate(host, { ...input, prompt, instructions });
        return { ...reply, text: scrubPatterns(reply.text).text };
      }
      requireCapability(guard(), PluginCapability.InvokeModels);
      signal.throwIfAborted();
      if (member.model === undefined) throw new Error("Choose a Council model.");
      const started = performance.now();
      let model = member.model;
      const call = host.client.text(model, prompt, { system: instructions, caller: input.origin.caller, maxOutputTokens: 2000 })
        .onStarted(({ address }) => { model = address; });
      const abort = () => { call.cancel(); };
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) abort();
        const result = await call;
        if (isAiCallError(result)) throw new Error("The model could not reply.");
        const text = scrubPatterns(aiMessageText(result.message)).text;
        if (text.trim() === "") throw new Error("The model returned an empty reply.");
        return {
          text,
          model,
          totalTokens: usageTotal(result.usage),
          elapsedMs: Math.round(performance.now() - started),
          endedAt: new Date().toISOString(),
          ...(result.usage.cost === undefined ? {} : { costUsd: result.usage.cost }),
        };
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
    async deliver({ runId, origin, topic, answer }) {
      const key = `council:${runId}`;
      await host.startTurn({
        caller: origin.caller, sessionId: origin.sessionId, timelineId: origin.timelineId,
        idempotencyKey: key, externalRef: key, metadata: { trigger: TurnTrigger.JobResult, job_id: runId },
        message: `<council_result job="${runId}">\n${safeText(topic)}\n\n${safeText(answer)}\n</council_result>\n\n(This is the answer from Council to a previous request.)`,
      });
    },
  };
}
