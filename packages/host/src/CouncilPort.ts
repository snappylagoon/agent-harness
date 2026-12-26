import { ContextReferenceKind } from "@agent-harness/core";
import { PluginCapability, requireCapability } from "@agent-harness/kernel";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_ID, COUNCIL_SESSION_TYPE, isCouncilConversation } from "@agent-harness/plugin-council";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { loadSession, SessionAction } from "@agent-harness/sessions/services";

import { invokeCouncilAssignment } from "./CouncilDelegate";
import { releaseCouncilWorktrees } from "./CouncilWorktrees";
import { councilFiles, councilSkills } from "./CouncilReferences";
import type { IHost } from "./Host";
import { snapshotCouncilMember } from "./Personalities";

const MAX_TURNS = 12;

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
      requireCapability(guard(), PluginCapability.SpawnSubagents);
      const reply = await invokeCouncilAssignment(host, { ...input, prompt, instructions });
      return { ...reply, text: scrubPatterns(reply.text).text };
    },
    release: ({ runId }) => releaseCouncilWorktrees(host, runId),
  };
}
