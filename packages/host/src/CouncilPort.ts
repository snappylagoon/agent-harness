import { ContextReferenceKind, TurnTrigger } from "@agent-harness/core";
import { PluginCapability, requireCapability } from "@agent-harness/kernel";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_ID, COUNCIL_SESSION_TYPE, isCouncilConversation } from "@agent-harness/plugin-council";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { loadSession, SessionAction } from "@agent-harness/sessions/services";

import { invokeCouncilDelegate } from "./CouncilDelegate";
import { councilFiles, councilSkills } from "./CouncilReferences";
import type { IHost } from "./Host";
import { snapshotCouncilMember } from "./Personalities";

const MAX_TURNS = 12;

function safeText(value: string): string {
  return value.replace(/<(?=\/?[A-Za-z_!?])/g, "&lt;");
}

export function councilPort(host: IHost, defaultModel?: string): CouncilPort {
  const guard = () => host.kernel.lookupGuard(COUNCIL_ID);
  return {
    snapshotMember: (member, userId) => snapshotCouncilMember(host.kernel.root, userId, member),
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
        const context = input.context ?? "";
        return {
          model,
          sessionType: isCouncilConversation(session) ? COUNCIL_SESSION_TYPE : session.sessionType,
          context: context.slice(0, COUNCIL_CONTEXT_LIMIT),
          skillInstructions: scrubPatterns(councilSkills(env, session.id, skills, input.focus)).text,
          origin: { sessionId: session.id, timelineId, turnId: last?.id ?? null, caller: input.caller },
        };
      }, "council.prepare");
      const files = await councilFiles(host, input, input.references ?? [], COUNCIL_CONTEXT_LIMIT - brief.context.length);
      return { ...brief, context: scrubPatterns(brief.context + files).text };
    },
    async coordinate(input, prepare) {
      requireCapability(guard(), PluginCapability.SpawnDelegates);
      const skills = await host.withReadEnv((env) => Promise.resolve(councilSkills(env, input.origin.sessionId, input.member.skills ?? [])), "council.chair.skills");
      const instructions = scrubPatterns([input.member.personalitySnapshot?.text, input.member.systemPrompt, input.instructions, skills].filter(Boolean).join("\n\n")).text;
      const reply = await invokeCouncilDelegate(host, { ...input, instructions }, prepare);
      return { ...reply, text: scrubPatterns(reply.text).text };
    },
    async invoke(input) {
      const { member, signal } = input;
      signal.throwIfAborted();
      const skills = await host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
        if (session.tenant !== host.tenant) throw new Error("Council belongs to another tenant.");
        return councilSkills(env, session.id, member.skills ?? []);
      }, "council.invoke.authorize");
      const prompt = scrubPatterns(input.prompt).text;
      const instructions = scrubPatterns([member.personalitySnapshot?.text, member.systemPrompt, input.instructions, skills].filter(Boolean).join("\n\n")).text;
      requireCapability(guard(), PluginCapability.SpawnDelegates);
      const reply = await invokeCouncilDelegate(host, { ...input, prompt, instructions });
      return { ...reply, text: scrubPatterns(reply.text).text };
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
