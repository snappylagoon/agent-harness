import { AiRole, aiMessageText, isAiCallError, TurnTrigger } from "@agent-harness/core";
import { PluginCapability, requireCapability } from "@agent-harness/kernel";
import { COUNCIL_ID, MemberKind } from "@agent-harness/plugin-council";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { loadSession, SessionAction } from "@agent-harness/sessions/services";

import { invokeCouncilDelegate } from "./CouncilDelegate";
import type { IHost } from "./Host";

const MAX_CONTEXT = 12_000;
const MAX_TURNS = 12;

function safeText(value: string): string {
  return value.replace(/<(?=\/?[A-Za-z_!?])/g, "&lt;");
}

export function councilPort(host: IHost, defaultModel?: string): CouncilPort {
  const guard = () => host.kernel.lookupGuard(COUNCIL_ID);
  return {
    prepare(input) {
      requireCapability(guard(), PluginCapability.InvokeModels);
      return host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
        const timelineId = session.activeTimelineId;
        if (timelineId === null) throw new Error("Open a chat before starting Council.");
        const turns = await env.uow.turns.tailOfTimeline(timelineId, MAX_TURNS);
        const last = turns.at(-1);
        const model = session.labels.model?.trim() || [...turns].reverse().find((turn) => turn.model !== null)?.model || defaultModel || null;
        const messages = await env.uow.messages.ofTurns(turns.map((turn) => turn.id));
        const context = messages
          .filter(({ message }) => message.role === AiRole.USER || message.role === AiRole.ASSISTANT)
          .map(({ message }) => `${message.role}: ${aiMessageText(message)}`).join("\n");
        return {
          model,
          context: scrubPatterns(context.slice(-MAX_CONTEXT)).text,
          origin: { sessionId: session.id, timelineId, turnId: last?.id ?? null, caller: input.caller },
        };
      }, "council.prepare");
    },
    async invoke(input) {
      const { member, signal } = input;
      signal.throwIfAborted();
      if (member.kind === MemberKind.Agent) {
        requireCapability(guard(), PluginCapability.SpawnDelegates);
        const reply = await invokeCouncilDelegate(host, {
          ...input, prompt: scrubPatterns(input.prompt).text, instructions: scrubPatterns(input.instructions).text,
        });
        return { ...reply, text: scrubPatterns(reply.text).text };
      }
      requireCapability(guard(), PluginCapability.InvokeModels);
      await host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
        if (session.tenant !== host.tenant) throw new Error("Council belongs to another tenant.");
      }, "council.model.authorize");
      signal.throwIfAborted();
      const request = scrubPatterns(`${input.instructions}\n\n${input.prompt}`).text;
      const call = host.client.text(member.model, request, { caller: input.origin.caller, maxOutputTokens: 2000 });
      const abort = () => { call.cancel(); };
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) abort();
        const result = await call;
        if (isAiCallError(result)) throw new Error("The model could not reply.");
        const text = scrubPatterns(aiMessageText(result.message)).text;
        if (text.trim() === "") throw new Error("The model returned an empty reply.");
        return { text, ...(result.usage.cost === undefined ? {} : { costUsd: result.usage.cost }) };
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
