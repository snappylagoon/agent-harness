import { ContextReferenceKind } from "@agent-harness/core";
import { PluginCapability, requireCapability } from "@agent-harness/kernel";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { loadSession, SessionAction } from "@agent-harness/sessions/services";

import { invokeCouncilAssignment } from "./CouncilDelegate";
import { releaseCouncilWorktrees } from "./CouncilWorktrees";
import { councilFiles, councilSkills } from "./CouncilReferences";
import type { IHost } from "./Host";
import { snapshotCouncilMember } from "./Personalities";

const MAX_TURNS = 12;

export function councilPort(host: IHost, defaultModel?: string): CouncilPort {
  const guard = () => host.kernel.lookupGuard(host.council.id);
  return {
    snapshotMember: (member, userId) => snapshotCouncilMember(host.kernel.root, host.council, userId, member),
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
          sessionType: host.council.isConversation(session) ? host.council.sessionType : session.sessionType,
          context: context.slice(0, host.council.contextLimit),
          skillInstructions: host.secrets.scrub(councilSkills(env, session.id, skills, input.focus)).text,
          origin: { sessionId: session.id, timelineId, turnId: last?.id ?? null, caller: input.caller },
        };
      }, "council.prepare");
      const files = await councilFiles(host, input, input.references ?? [], host.council.contextLimit - brief.context.length);
      return { ...brief, context: host.secrets.scrub(brief.context + files).text };
    },
    async invoke(input) {
      const { member, signal } = input;
      signal.throwIfAborted();
      const skills = await host.withReadEnv(async (env) => {
        const session = await loadSession(env, input.origin.sessionId, input.origin.caller, { action: SessionAction.Run });
        if (session.tenant !== host.tenant) throw new Error("Council belongs to another tenant.");
        return councilSkills(env, session.id, member.skills ?? []);
      }, "council.invoke.authorize");
      const prompt = host.secrets.scrub(input.prompt).text;
      const instructions = host.secrets.scrub([member.personalitySnapshot?.text, member.systemPrompt, input.instructions, skills].filter(Boolean).join("\n\n")).text;
      requireCapability(guard(), PluginCapability.SpawnSubagents);
      const reply = await invokeCouncilAssignment(host, { ...input, prompt, instructions });
      return { ...reply, text: host.secrets.scrub(reply.text).text };
    },
    release: ({ runId }) => releaseCouncilWorktrees(host, runId),
  };
}
