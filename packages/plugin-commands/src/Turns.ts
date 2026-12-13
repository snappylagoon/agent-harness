import { OPERATIONS } from "@agent-harness/core";
import { CommandAccess, CommandRequires } from "@agent-harness/kernel";
import type { ICommandContext, ICommandOutcome } from "@agent-harness/kernel";

import { action, callerOf, client, compactCount, domain, done, friendly, hostOf, prompt, refused, text } from "./Builtin";
import { ClientAction } from "./ClientActions";
import { given } from "./Sessions";

async function answer(context: ICommandContext, approved: boolean): Promise<ICommandOutcome> {
  const host = hostOf(context);
  const caller = callerOf(context);
  const waiting = await host.listPendingApprovals({ caller, sessionId: context.sessionId });
  const oldest = waiting[0];
  if (oldest === undefined) {
    return refused("Nothing is waiting for approval.");
  }
  await host.answerApproval({ caller, sessionId: context.sessionId, askId: oldest.askId, raisedSessionId: oldest.raisedSessionId, approved });
  return done(`${approved ? "Approved" : "Turned down"}: ${oldest.title}.`, "approval.answered");
}

/** Plugin `commands-turns`: /stop /steer /approve /deny, the client commands /queue /context /cost /usage, and the prompt command /delegate. */
export default domain("commands-turns", {
  stop: action(CommandAccess.Write, { description: "Stop the running turn" }, async (_values, context) => {
    const out = await hostOf(context).cancelTurn({ caller: callerOf(context), sessionId: context.sessionId });
    return out.turn === null ? refused("No turn is running.") : done("Stopped.", "turn.canceled");
  }),
  steer: action(CommandAccess.Write, { description: "Say something to the running turn", arguments: [text("text", "What to tell it", true)] }, async (values, context) => {
    const message = given(values, "text");
    if (message === undefined) {
      return refused("/steer needs text: /steer <text>");
    }
    const out = await hostOf(context).steer({ caller: callerOf(context), sessionId: context.sessionId, message, mode: "inject" });
    return done(out.queued ? "Queued: it reaches the turn at its next step." : "Sent.", "request.steer");
  }),
  approve: action(CommandAccess.Write, { description: "Approve the oldest call waiting for you", requires: CommandRequires.Run }, (_values, context) => answer(context, true)),
  deny: action(CommandAccess.Write, { description: "Turn down the oldest call waiting for you", requires: CommandRequires.Run }, (_values, context) => answer(context, false)),
  compact: action(CommandAccess.Write, { description: "Summarise the conversation so far, now", arguments: [text("instructions", "What the summary should keep or focus on")], argumentHint: "[instructions]", requires: CommandRequires.Run }, (values, context) =>
    friendly(async () => {
      const instructions = given(values, "instructions");
      const out = await hostOf(context).runSessionOperation({ caller: callerOf(context), sessionId: context.sessionId, operation: OPERATIONS["summaries.session"].id, ...(instructions === undefined ? {} : { input: { guidance: instructions } }) });
      const { tokensBefore, tokensAfter } = out.result as { tokensBefore: number; tokensAfter: number };
      return done(`Compacted: ${compactCount(tokensBefore)} -> ${compactCount(tokensAfter)} tokens`, "session.summary");
    }),
  ),
  queue: client(ClientAction.OpenQueue, { description: "Open the queue of waiting messages" }),
  context: client(ClientAction.OpenContext, { description: "Show how full the context is" }),
  cost: client(ClientAction.OpenCost, { description: "Show what this conversation cost" }),
  usage: client(ClientAction.OpenUsage, { description: "Show the tokens this conversation used" }),
  delegate: prompt(
    CommandAccess.Write,
    { description: "Ask the model to hand a task to a sub-agent", arguments: [text("task", "The task to delegate", true)] },
    "Delegate the following task to the sub-agent that fits it best (use its delegate tool), then report what it found.\n\nTask: $task",
  ),
});
