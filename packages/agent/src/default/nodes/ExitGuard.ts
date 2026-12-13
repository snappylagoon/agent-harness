/**
 * `exit_guard`: the gate on the way out. The loop reached a final answer; before the turn ends, the `stop` hooks (a delegate's
 * turn: `subagent_stop`) may keep it going.
 *
 * The graph enters it only when the turn has hooks (`exitGuarded`), so a turn with none routes exactly as before.
 *
 * | The gates decide | |
 * |---|---|
 * | nothing, `allow`, `defer`, `ask` | the turn ends as it would |
 * | `continue: true`, or `block` | the turn does not end: the hook's reason is said to the model as a `user` message, `[from hook <id>] <reason>`, and the loop runs another step |
 * | a closed hook that failed or timed out | the same as a `block` (the reason says the hook failed); an open one allows |
 *
 * The reason is said through steering (`inject`), so it shows as `control.accepted` and `control.applied` and is a message of
 * the transcript like any. At most `HOOK_DEFAULTS.maxContinues` times in a row: the dispatcher counts a `continue: true`, and the
 * node counts what it has said (a `block`, and a failure, are not counted by the dispatcher), so a hook that never lets go
 * cannot keep a turn from ending; the turn ends with the answer it has, and the `hook.completed` of that call shows the hook's
 * own answer. A continue never goes past the turn's budget: the next model call is judged as always, and a spent one ends the
 * turn `exhausted`.
 */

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

/** What a hook's instruction to the model begins with, and what the node counts to know how often it kept the turn going. */
const HOOK_LABEL = "[from hook ";

/** Said when the hook gave no reason. */
const NO_REASON = "do not stop yet: continue the work";

/** The turn has hooks, so the final answer goes through the exit guard. Without hooks the graph does not enter it. */
export const exitGuarded = condition("the turn has hooks", (move: AiMove): boolean => move.step.hooks.active);

/** The guard said something to the model: the turn goes on. (A person's own steer is never waiting here: the graph goes round first.) */
export const exitKept = condition("a hook kept the turn going", (move: AiMove): boolean =>
  move.step.steering.has(AiAgentCommandName.Inject),
);

/** How many times hooks kept this turn going: the instructions they gave it. */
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
    // who spoke: the hook that blocked; else the gates of the event (a `continue` does not say which)
    const who = verdict.blockedBy ?? step.hooks.gateIds(event).join(", ");
    const said = `${HOOK_LABEL}${who}] ${verdict.reason ?? NO_REASON}`;
    const message = aiMessageFromText(AiRole.USER, said, { id: step.ids() });
    step.steering.submit(aiSteer(AiAgentCommandName.Inject, message, { by: `hook:${who}` }));
    return AiNodeOutput.success([]);
  }
}

export const EXIT_GUARD = new ExitGuard();
