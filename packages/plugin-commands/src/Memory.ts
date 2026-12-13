import { CommandAccess, CommandRequires } from "@agent-harness/kernel";

import { action, callerOf, client, domain, done, hostOf, refused, text } from "./Builtin";
import { ClientAction } from "./ClientActions";
import { given } from "./Sessions";

/** The kind of the fact `/remember` writes. */
const REMEMBERED_KIND = "fact";

/** Plugin `commands-memory`: /remember /forget, and the client commands /memory /labels. */
export default domain("commands-memory", {
  remember: action(CommandAccess.Write, { description: "Remember something about this conversation", arguments: [text("text", "What to remember", true)], requires: CommandRequires.Admin }, async (values, context) => {
    const statement = given(values, "text");
    if (statement === undefined) {
      return refused("/remember needs text: /remember <text>");
    }
    await hostOf(context).addMemory({ caller: callerOf(context), sessionId: context.sessionId, kind: REMEMBERED_KIND, statement });
    return done("Remembered.", "memory.added");
  }),
  forget: action(CommandAccess.Admin, { description: "Forget the fact that says this", arguments: [text("text", "Words of the fact", true)], confirm: true }, async (values, context) => {
    const wanted = given(values, "text")?.toLowerCase();
    if (wanted === undefined) {
      return refused("/forget needs text: /forget <text>");
    }
    const host = hostOf(context);
    const caller = callerOf(context);
    const found = (await host.listMemory({ caller, sessionId: context.sessionId })).items.filter((fact) => fact.statement.toLowerCase().includes(wanted));
    if (found.length === 0) {
      return refused("No fact of this conversation says that.");
    }
    if (found.length > 1) {
      return refused(`${found.length} facts say that: be more precise, or remove one in the Memory screen.`);
    }
    const out = await host.removeMemory({ caller, sessionId: context.sessionId, memoryId: found[0]!.id });
    return out.removed ? done("Forgotten.", "memory.removed") : refused("The fact was already gone.");
  }),
  memory: client(ClientAction.OpenMemory, { description: "Open the Memory screen" }),
  labels: client(ClientAction.OpenLabels, { description: "Open the labels manager" }),
});
