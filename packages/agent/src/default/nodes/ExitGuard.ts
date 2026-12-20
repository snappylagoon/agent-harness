
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { AiAgentCommandName } from "../../events/Kinds";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { condition } from "../../engine/Conditions";
import type { AiMove } from "../../engine/Move";
import { aiSteer } from "../../engine/Steering";
import type { AiGraphStep } from "../../engine/Step";
import { HookDecisionKind } from "../../hooks/Decision";
import { HOOK_DEFAULTS } from "../../hooks/Dispatcher";
import { HookEvent } from "../../hooks/Names";
import { AiGeneratedExtension, latest } from "../../records/Messages";

const HOOK_LABEL = "[from hook ";

const NO_REASON = "do not stop yet: continue the work";

export const exitGuarded = condition("the turn has hooks", (move: AiMove): boolean => move.step.hooks.active);

export const exitKept = condition("a hook kept the turn going", (move: AiMove): boolean =>
  move.step.steering.has(AiAgentCommandName.Inject),
);

function kept(messages: readonly AiMessage[]): number {
  return messages.filter((message) => message.role === AiRole.USER && aiMessageText(message).startsWith(HOOK_LABEL)).length;
}

export class ExitGuard extends AiNode {
  constructor(name?: string | null) {
    super(name ?? "exit_guard");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const messages = input.context.turn.messages;
    const continues = kept(messages);
    let text: string | null = null;
    for (let at = messages.length - 1; at >= 0 && text === null; at -= 1) {
      const message = messages[at];
      if (message !== undefined && message.role === AiRole.ASSISTANT) {
        text = aiMessageText(message);
      }
    }
    const generated = latest(messages, AiGeneratedExtension);
    const own = {
      step: input.context.turn.spend.steps,
      stop_reason: generated === null ? null : generated.stopReason,
      continues,
      answer_text: text === null || step.redact === null ? text : step.redact(text),
    };
    const delegate = step.hooks.delegate;
    const event = delegate === null ? HookEvent.Stop : HookEvent.SubagentStop;
    const verdict = await step.hooks.gate(
      event,
      delegate === null
        ? own
        : {
            ...own,
            agent_name: delegate.name,
            child_session_id: step.hooks.sessionId,
            parent_session_id: delegate.parentSessionId,
            parent_turn_id: delegate.parentTurnId,
          },
    );
    const keepGoing = verdict.continue || verdict.decision === HookDecisionKind.Block;
    if (!keepGoing || verdict.continueCapped || continues >= HOOK_DEFAULTS.maxContinues) {
      return AiNodeOutput.success([]);
    }
    const who = verdict.blockedBy ?? step.hooks.gateIds(event).join(", ");
    const said = `${HOOK_LABEL}${who}] ${verdict.reason ?? NO_REASON}`;
    const message = aiMessageFromText(AiRole.USER, said, { id: step.ids() });
    step.steering.submit(aiSteer(AiAgentCommandName.Inject, message, { by: `hook:${who}` }));
    return AiNodeOutput.success([]);
  }
}

export const EXIT_GUARD = new ExitGuard();
