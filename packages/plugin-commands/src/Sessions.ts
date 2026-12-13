import { OPERATIONS } from "@agent-harness/core";
import { CommandAccess, CommandRequires } from "@agent-harness/kernel";
import type { CommandValues } from "@agent-harness/kernel";

import { action, callerOf, client, domain, done, friendly, hostOf, refused, sessionArgument, text } from "./Builtin";
import { compactCount } from "./Builtin";
import { ClientAction } from "./ClientActions";

/** The turn states a retry answers: the ones where the turn did not give an answer (`SessionTurnState`; this package does not import the session layer). */
const FAILED_TURN = /^(?:failed|timed_out|exhausted)$/;

/** `/export` options: an optional format word first (`md`, `markdown` or `json`), then an optional file name (the rest of the line). */
export function exportOptions(raw: string | undefined): { readonly format: "markdown" | "json"; readonly name: string | undefined } {
  const words = (raw ?? "").split(/\s+/).filter((word) => word !== "");
  const first = words[0]?.toLowerCase();
  const format = first === "json" ? "json" : "markdown";
  const rest = (first === "json" || first === "md" || first === "markdown" ? words.slice(1) : words).join(" ");
  return { format, name: rest === "" ? undefined : rest };
}

/** A string argument, trimmed; undefined when it is empty or absent. */
export const given = (values: CommandValues, name: string): string | undefined => {
  const value = values[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/** Plugin `commands-sessions`: /rename /archive /restore /delete /branch /label /regenerate /retry, and the client commands /new /edit /resume. */
export default domain("commands-sessions", {
  rename: action(CommandAccess.Write, { description: "Rename this conversation; with no title, name it automatically now", arguments: [text("title", "The new title")], requires: CommandRequires.Admin }, async (values, context) => {
    const title = given(values, "title");
    if (title === undefined) {
      // no title given: the automatic one, now (a manual run of the title operation: it sets the title over a person's, as the model's)
      return await friendly(async () => {
        const made = await hostOf(context).runSessionOperation({ caller: callerOf(context), sessionId: context.sessionId, operation: OPERATIONS["title.generate"].id });
        return done(`Renamed to "${(made.result as { text: string }).text}".`, "session.title");
      });
    }
    // a person's own title is a run decided by the person: no model is called
    await hostOf(context).runSessionOperation({ caller: callerOf(context), sessionId: context.sessionId, operation: OPERATIONS["title.generate"].id, input: { title } });
    return done(`Renamed to "${title}".`, "session.title");
  }),
  archive: action(CommandAccess.Admin, { description: "Archive this conversation (close it)", confirm: true }, async (_values, context) => {
    await hostOf(context).updateSession({ caller: callerOf(context), sessionId: context.sessionId, state: "closed" });
    return done("Archived.", "session.state");
  }),
  restore: action(CommandAccess.Admin, { description: "Restore an archived conversation" }, async (_values, context) => {
    await hostOf(context).updateSession({ caller: callerOf(context), sessionId: context.sessionId, state: "active" });
    return done("Restored.", "session.state");
  }),
  delete: action(CommandAccess.Admin, { description: "Delete this conversation for good", confirm: true }, async (_values, context) => {
    const out = await hostOf(context).deleteSession({ caller: callerOf(context), sessionId: context.sessionId });
    return out.deleted ? done("Deleted.", "session.deleted") : refused("Nothing was deleted.");
  }),
  branch: action(CommandAccess.Write, { description: "Branch a new conversation from the last answer", requires: CommandRequires.View }, async (_values, context) => {
    const host = hostOf(context);
    const caller = callerOf(context);
    const { head } = await host.getSession({ caller, sessionId: context.sessionId });
    if (head === null) {
      return refused("There is no answer to branch from yet.");
    }
    const turn = await host.getTurn({ caller, sessionId: context.sessionId, turnId: head.id });
    const answer = [...turn.messages].reverse().find((one) => one.message.role.value === "assistant");
    if (answer === undefined) {
      return refused("The last turn has no answer to branch from.");
    }
    const branched = await host.branchFromMessage({ caller, sessionId: context.sessionId, messageId: answer.id });
    return done(`Branched into session ${branched.session.id} (${branched.copiedTurns} turns copied).`, "session.branched");
  }),
  label: action(
    CommandAccess.Write,
    { description: "Set a label of this conversation", arguments: [text("pair", "key=value", true)], argumentHint: "<key>=<value>", requires: CommandRequires.Admin },
    async (values, context) => {
      const pair = given(values, "pair") ?? "";
      const at = pair.indexOf("=");
      if (at < 1 || at === pair.length - 1) {
        return refused("/label takes a key and a value: /label <key>=<value>");
      }
      const key = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      const host = hostOf(context);
      const caller = callerOf(context);
      const { session } = await host.getSession({ caller, sessionId: context.sessionId });
      await host.updateSession({ caller, sessionId: context.sessionId, labels: { ...session.labels, [key]: value } });
      return done(`Label ${key} set.`, "session.labels");
    },
  ),
  regenerate: action(CommandAccess.Write, { description: "Answer the last message again" }, async (_values, context) => {
    const { head } = await hostOf(context).getSession({ caller: callerOf(context), sessionId: context.sessionId });
    if (head === null) {
      return refused("There is nothing to answer again yet.");
    }
    const started = await hostOf(context).startRegenerate({ caller: callerOf(context), sessionId: context.sessionId, turnId: head.id });
    return done(`Answering again in turn ${started.turn.id}.`, "turn.regenerated");
  }),
  retry: action(CommandAccess.Write, { description: "Try the last turn again, when it failed" }, async (_values, context) => {
    const { head } = await hostOf(context).getSession({ caller: callerOf(context), sessionId: context.sessionId });
    if (head === null || !FAILED_TURN.test(head.state)) {
      return refused("The last turn did not fail, so there is nothing to retry (/regenerate answers it again).");
    }
    const started = await hostOf(context).startRegenerate({ caller: callerOf(context), sessionId: context.sessionId, turnId: head.id });
    return done(`Trying again in turn ${started.turn.id}.`, "turn.retried");
  }),
  export: action(CommandAccess.Read, { description: "Write this conversation to a file in its working folder", arguments: [text("options", "md or json, then an optional file name")], argumentHint: "[md|json] [name]", requires: CommandRequires.View }, (values, context) =>
    friendly(async () => {
      const { format, name } = exportOptions(given(values, "options"));
      const out = await hostOf(context).exportSession({ caller: callerOf(context), sessionId: context.sessionId, format, ...(name === undefined ? {} : { name }) });
      return done(`Exported to ${out.path} (${compactCount(out.bytes)} bytes).`, "workspace.file");
    }),
  ),
  new: client(ClientAction.NewSession, { description: "Start a new conversation", arguments: [text("model", "The model to start with")] }),
  edit: client(ClientAction.EditLastMessage, { description: "Edit your last message" }),
  resume: client(ClientAction.OpenSession, { description: "Open another conversation", arguments: [sessionArgument("session", "The conversation to open")] }),
});
