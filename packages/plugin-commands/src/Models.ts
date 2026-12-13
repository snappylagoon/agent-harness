import { CommandAccess, CommandRequires } from "@agent-harness/kernel";
import type { ICommandContext } from "@agent-harness/kernel";

import { action, callerOf, choice, client, domain, done, hostOf, refused, text } from "./Builtin";
import { ClientAction } from "./ClientActions";
import { given } from "./Sessions";

/** The session labels the chat keeps its model choice in (the app reads and writes the same two). */
export const MODEL_LABEL = "model";
export const REASONING_LABEL = "reasoning";

/** The approval modes a person may name: `ask` is the strictest (nothing runs unasked), the others let the tools of that class run. */
export const APPROVAL_MODES = ["ask", "read", "write", "delete"] as const;

const APPROVAL_SAYS: Readonly<Record<(typeof APPROVAL_MODES)[number], string>> = {
  ask: "Every tool that changes something asks first.",
  read: "Tools that read run without asking.",
  write: "Tools that read or write run without asking.",
  delete: "Every tool runs without asking.",
};

async function labelled(context: ICommandContext, key: string, value: string): Promise<void> {
  const host = hostOf(context);
  const caller = callerOf(context);
  const { session } = await host.getSession({ caller, sessionId: context.sessionId });
  await host.updateSession({ caller, sessionId: context.sessionId, labels: { ...session.labels, [key]: value } });
}

/** Plugin `commands-models`: /model /reasoning /limits /approvals (the settings layer of the session; the engine refuses a widening), and the client command /settings. */
export default domain("commands-models", {
  model: action(CommandAccess.Write, { description: "Choose the model of this conversation", arguments: [text("name", "The model address", true)], requires: CommandRequires.Admin }, async (values, context) => {
    const name = given(values, "name");
    if (name === undefined) {
      return refused("/model needs a model: /model <name>");
    }
    await labelled(context, MODEL_LABEL, name);
    return done(`Model set to ${name}.`, "session.labels");
  }),
  reasoning: action(CommandAccess.Write, { description: "Choose how hard the model thinks", arguments: [text("level", "The reasoning level (low, medium, high ...)", true)], requires: CommandRequires.Admin }, async (values, context) => {
    const level = given(values, "level");
    if (level === undefined) {
      return refused("/reasoning needs a level: /reasoning <level>");
    }
    await labelled(context, REASONING_LABEL, level);
    return done(`Reasoning set to ${level}.`, "session.labels");
  }),
  limits: action(
    CommandAccess.Write,
    { description: "Limit the steps of a turn in this conversation", arguments: [choice("what", "What to limit", ["steps"], true), text("value", "A number, or off", true)], argumentHint: "steps <n|off>", requires: CommandRequires.Admin },
    async (values, context) => {
      const value = given(values, "value");
      const steps = value === "off" ? null : Number(value);
      if (steps !== null && (!Number.isInteger(steps) || steps < 1)) {
        return refused("/limits steps takes a whole number of at least 1, or off.");
      }
      await hostOf(context).updateSessionSettings({ caller: callerOf(context), sessionId: context.sessionId, config: { agent: { budget: { maxSteps: steps } } } });
      return done(steps === null ? "No limit on steps." : `Turns stop after ${steps} steps.`, "settings.agent.budget.maxSteps");
    },
  ),
  approvals: action(
    CommandAccess.Write,
    { description: "Choose which tools run without asking", arguments: [choice("mode", "ask, or the class that runs unasked", APPROVAL_MODES, true)], requires: CommandRequires.Admin },
    async (values, context) => {
      const mode = (given(values, "mode") ?? "ask") as (typeof APPROVAL_MODES)[number];
      await hostOf(context).updateSessionSettings({ caller: callerOf(context), sessionId: context.sessionId, config: { agent: { approvals: { autoApprove: mode === "ask" ? null : mode } } } });
      return done(APPROVAL_SAYS[mode], "settings.agent.approvals.autoApprove");
    },
  ),
  settings: client(ClientAction.OpenSettings, { description: "Open the settings of this conversation" }),
});
