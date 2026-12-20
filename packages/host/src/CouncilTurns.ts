import { AiSignalHarness, AiTurnOutcome, aiHarnessEnd, aiModelFinished, aiSessionTitled, failedEnd, titled } from "@agent-harness/agent";
import type { AiAgentContext, IAiHarnessServices } from "@agent-harness/agent";
import { AiErrorCode, AiResolvedTextSettingsSchema, AiRole, AiStopReason, AiTurnSchema, ContextReferenceKind, HARNESS_NAME, aiMessageFromText, aiMessageSkills, aiMessageText } from "@agent-harness/core";
import { COUNCIL_CONTEXT_LIMIT, COUNCIL_SESSION_TYPE, referenceSchema } from "@agent-harness/plugin-council";
import { isBuiltAgent } from "@agent-harness/sessions";
import type { IAgentSource } from "@agent-harness/sessions";

import type { IHost } from "./Host";

const turnSettings = AiResolvedTextSettingsSchema.parse({ modelId: COUNCIL_SESSION_TYPE, maxOutputTokens: COUNCIL_CONTEXT_LIMIT });

class CouncilTurnHarness extends AiSignalHarness {
  override name = COUNCIL_SESSION_TYPE;
  private readonly controller = new AbortController();

  constructor(private readonly host: IHost, private readonly sessionId: string, private readonly untitled: boolean) { super(); }

  async textSettings() { return turnSettings; }

  override stop(): void { this.controller.abort(); }

  override async *signals(context: AiAgentContext, step: IAiHarnessServices) {
    const caller = step.caller ?? context.turn.caller;
    const runner = this.host.kernel.root.get("councilConversation")?.runner;
    const message = context.turn.messages.findLast((one) => one.role === AiRole.USER);
    if (caller === null || runner === undefined || message === undefined) {
      yield failedEnd(AiErrorCode.InvalidInput, "Council is unavailable for this turn.");
      return;
    }
    // Older Council turns recorded a first title without projecting it onto the session.
    const storedTitle = this.untitled ? titled(context.messages) : null;
    if (storedTitle !== null) yield aiSessionTitled(storedTitle.text);
    const focus = aiMessageText(message);
    const selected = aiMessageSkills(message).map((part) => part.text).join("");
    const history = context.messages.slice(0, -context.turn.messages.length)
      .filter((one) => one.role === AiRole.USER || one.role === AiRole.ASSISTANT)
      .slice(-6)
      .map((one) => `${one.role}: ${aiMessageText(one).replace(/<\/?council_result[^>]*>/g, "").trim().slice(0, 900)}`)
      .join("\n\n");
    const brief = [selected.slice(0, 3_000), history].filter(Boolean).join("\n\n").slice(0, COUNCIL_CONTEXT_LIMIT - 3_000);
    try {
      const turnId = context.turn.turnId;
      const references = await this.host.withReadEnv(async (env) => {
        const requests = await env.uow.requests.appliedTo(this.sessionId, turnId);
        return requests.flatMap((request) => {
          const stored = request.options["references"];
          return Array.isArray(stored) ? stored.flatMap((entry) => {
            const parsed = referenceSchema.safeParse(entry);
            return parsed.success && parsed.data.kind !== ContextReferenceKind.Skill ? [parsed.data] : [];
          }) : [];
        }).slice(0, 32);
      }, "council.turn.references");
      const result = await runner.runTurn(this.host.councilPort, { sessionId: this.sessionId, turnId, caller, focus, context: brief, references }, this.controller.signal);
      if (result === null) {
        yield aiHarnessEnd(AiTurnOutcome.Canceled);
        return;
      }
      const text = result.answer.replace(/<(?=\/?[A-Za-z_!?])/g, "&lt;");
      yield aiModelFinished(AiTurnSchema.parse({
        message: aiMessageFromText(AiRole.ASSISTANT, `<council_result job="${result.id}">\n${text}\n</council_result>`, { id: step.ids() }),
        stopReason: AiStopReason.EndTurn, usage: { inputTokens: 0, outputTokens: 0 },
      }));
      yield aiHarnessEnd(AiTurnOutcome.Completed);
    } catch (error) {
      if (this.controller.signal.aborted) yield aiHarnessEnd(AiTurnOutcome.Canceled);
      else yield failedEnd(AiErrorCode.InvalidInput, error instanceof Error ? error.message : "Council could not answer.");
    }
  }
}

export function withCouncilTurns(host: IHost, source: IAgentSource | null): IAgentSource | null {
  if (source === null) return null;
  return {
    async agentFor(session, config, options) {
      if (session.sessionType !== COUNCIL_SESSION_TYPE) return source.agentFor(session, config, options);
      const built = await source.agentFor(session, { ...config, harness: HARNESS_NAME }, options);
      const harness = new CouncilTurnHarness(host, session.id, session.title === null);
      return isBuiltAgent(built) ? { ...built, agent: built.agent.withHarness(harness) } : built.withHarness(harness);
    },
  };
}
