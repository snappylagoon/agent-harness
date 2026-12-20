import { AiCallerSchema } from "@agent-harness/core";
import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context, ICommandContext, ICommandEntry } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { COUNCIL_CONFIGURE_COMMAND, COUNCIL_ID, COUNCIL_REPLY_COMMAND, COUNCIL_RUN_COMMAND, CouncilCollection, referencesSchema, rosterSchema, sessionRosterSchema } from "./Config";
import { CouncilConversation } from "./Conversation";
import type { CouncilPort } from "./Port";
import { CouncilRunner } from "./Runner";

function portOf(context: ICommandContext): CouncilPort {
  const { councilPort } = context.host as { readonly councilPort?: CouncilPort };
  if (councilPort === undefined) throw new Error("Council is unavailable on this host.");
  return councilPort;
}

const manifest = { tier: "document", schema_version: 1, schema: { type: "object" }, fields: {} } as const;

export default definePlugin({
  name: COUNCIL_ID,
  inject: ["commands", "data"],
  capabilities: [PluginCapability.ContributeCommands, PluginCapability.InvokeModels, PluginCapability.SpawnDelegates],
  data: { collections: Object.values(CouncilCollection) },
  async apply(ctx) {
    const data = dataOf(ctx as Context);
    const presets = await data.collection(COUNCIL_ID, { ...manifest, name: CouncilCollection.Presets, scopes: ["user"], api: "read_write" });
    await data.collection(COUNCIL_ID, { ...manifest, name: CouncilCollection.BoardPresets, scopes: ["user"], api: "read_write" });
    const runs = await data.collection(COUNCIL_ID, { ...manifest, name: CouncilCollection.Runs, scopes: ["session"], api: "read" });
    const rosters = await data.collection(COUNCIL_ID, { ...manifest, name: CouncilCollection.Rosters, scopes: ["session"], api: "read" });
    const lifecycle = ctx.root.get("pluginLifecycle");
    const id = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? COUNCIL_ID;
    const runner = new CouncilRunner(presets, runs, () => lifecycle?.retain(id) ?? (() => undefined), rosters);
    new CouncilConversation(ctx, runner);

    const focus = { name: "focus", description: "What the council should consider", type: "string", required: true } as const;
    const start: ICommandEntry = {
      kind: "action", access: "write", description: "Start a council in this chat.", modelInvocable: false,
      async handler(values, context) {
        try {
          const runId = await runner.start(portOf(context), {
            sessionId: context.sessionId,
            caller: AiCallerSchema.parse(context.caller),
            ...(typeof values.preset === "string" ? { presetId: values.preset } : {}),
            ...(typeof values.members === "number" ? { count: values.members } : {}),
            focus: typeof values.focus === "string" ? values.focus : "",
            ...(typeof values.context === "string" ? { context: values.context } : {}),
            ...(typeof values.request_id === "string" ? { requestId: values.request_id } : {}),
            ...(typeof values.roster === "string" ? { roster: rosterSchema.parse(JSON.parse(values.roster)) } : {}),
            ...(typeof values.references === "string" ? { references: referencesSchema.parse(JSON.parse(values.references)) } : {}),
          });
          return { ok: true, message: "Council running", effects: [runId] };
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : "Unable to start Council." };
        }
      },
    };
    const configured: ICommandEntry = {
      ...start,
      confirm: true,
      arguments: [
        { name: "preset", description: "Council preset", type: "string", required: false },
        { name: "members", description: "Number of members", type: "number", required: false },
        { name: "context", description: "Context selected for this question", type: "string", required: false },
        { name: "request_id", description: "Idempotency key for starting Council", type: "string", required: false },
        { name: "roster", description: "Council members and chair configuration", type: "string", required: false },
        { name: "references", description: "Selected context references", type: "string", required: false },
        focus,
      ],
    };

    const stop: ICommandEntry = {
      kind: "action", access: "write", description: "Stop a council in this chat.", modelInvocable: false,
      arguments: [{ name: "run", description: "Council run ID", type: "string", required: true }],
      async handler(values, context) {
        const stopped = await runner.cancel(context.sessionId, String(values.run));
        return stopped ? { ok: true, message: "Council stopped", effects: [] }
          : { ok: false, message: "This council is no longer running." };
      },
    };

    const retry: ICommandEntry = {
      kind: "action", access: "write", description: "Retry the Council answer.", modelInvocable: false,
      arguments: [{ name: "run", description: "Council run ID", type: "string", required: true }],
      async handler(values, context) {
        const retried = await runner.retry(portOf(context), {
          sessionId: context.sessionId, caller: AiCallerSchema.parse(context.caller), id: String(values.run),
        });
        return retried ? { ok: true, message: "Council retry started", effects: [] }
          : { ok: false, message: "This council cannot be retried." };
      },
    };

    let commands: (() => void)[] = [];
    const mount = () => {
      if (commands.length !== 0) return;
      commands = [
        ctx.commands.register(COUNCIL_CONFIGURE_COMMAND, {
          kind: "action", access: "admin", description: "Save the agent roster for a Council session.", modelInvocable: false, confirm: true,
          arguments: [{ name: "roster", description: "Council agents and chair", type: "string", required: true }],
          async handler(values, context) {
            try {
              const roster = sessionRosterSchema.parse(JSON.parse(String(values.roster)));
              await runner.configure(portOf(context), { sessionId: context.sessionId, caller: AiCallerSchema.parse(context.caller), roster });
              return { ok: true, message: "Council roster saved", effects: [] };
            } catch (error) {
              return { ok: false, message: error instanceof Error ? error.message : "Unable to save the Council roster." };
            }
          },
        }, ctx),
        ctx.commands.register(COUNCIL_ID, {
          kind: "action", access: "write", description: "Set up a Council question.", modelInvocable: false,
          arguments: [{ ...focus, required: false }],
          handler: () => ({ ok: false, message: "Set up your question in the chat composer, then select Send to Council." }),
        }, ctx),
        ctx.commands.register(COUNCIL_RUN_COMMAND, configured, ctx),
        ctx.commands.register(COUNCIL_REPLY_COMMAND, {
          kind: "action", access: "write", description: "Answer a Council member’s question.", modelInvocable: false,
          arguments: [
            { name: "run", description: "Council run ID", type: "string", required: true },
            { name: "question", description: "Council question ID", type: "string", required: true },
            { name: "text", description: "Reply to a plain-text question", type: "string", required: false },
            { name: "replies", description: "Structured question replies as JSON", type: "string", required: false },
          ],
          async handler(values, context) {
            try {
              const replies = values.replies === undefined ? undefined : JSON.parse(String(values.replies));
              const answered = await runner.answer(context.sessionId, String(values.run), String(values.question), String(values.text ?? ""), replies);
              return answered ? { ok: true, message: "Reply sent to Council", effects: [] }
                : { ok: false, message: "This Council question is no longer waiting." };
            } catch (error) {
              return { ok: false, message: error instanceof Error ? error.message : "Invalid Council reply." };
            }
          },
        }, ctx),
        ctx.commands.register("council:stop", stop, ctx),
        ctx.commands.register("council:retry", retry, ctx),
      ];
    };
    const unmount = () => {
      const current = commands;
      commands = [];
      for (const dispose of current) dispose();
    };
    mount();
    const off = lifecycle?.onDrain(id, (draining) => { if (draining) unmount(); else mount(); });
    ctx.effect(() => () => { off?.(); unmount(); });
  },
});
