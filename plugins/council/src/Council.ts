import { AiCallerSchema } from "@agent-harness/plugin-sdk";
import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { Context, ICommandContext, ICommandEntry } from "@agent-harness/plugin-sdk";
import { dataOf } from "@agent-harness/plugin-sdk";

import { COUNCIL_CONFIGURE_COMMAND, COUNCIL_ID, COUNCIL_REPLY_COMMAND, CouncilCollection, sessionRosterSchema } from "./Config";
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
  capabilities: [PluginCapability.ContributeCommands, PluginCapability.InvokeModels, PluginCapability.SpawnSubagents],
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
    const stop: ICommandEntry = {
      kind: "action", access: "write", description: "Stop a council in this chat.", modelInvocable: false,
      arguments: [{ name: "run", description: "Council run ID", type: "string", required: true }],
      async handler(values, context) {
        const stopped = await runner.cancel(context.sessionId, String(values.run));
        return stopped ? { ok: true, message: "Council stopped", effects: [] }
          : { ok: false, message: "This council is no longer running." };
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
          handler: () => ({ ok: false, message: "Type /council in the chat composer to open a new Council session." }),
        }, ctx),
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
      ];
    };
    const unmount = () => {
      const current = commands;
      commands = [];
      for (const dispose of current) dispose();
    };
    mount();
    const off = lifecycle?.onDrain(id, (draining: boolean) => { if (draining) unmount(); else mount(); });
    ctx.effect(() => () => { off?.(); unmount(); });
  },
});
