import { AiCallerSchema } from "@agent-harness/core";
import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context, ICommandContext, ICommandEntry } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { COUNCIL_ID, CouncilCollection } from "./Config";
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
    const runs = await data.collection(COUNCIL_ID, { ...manifest, name: CouncilCollection.Runs, scopes: ["session"], api: "read" });
    const lifecycle = ctx.root.get("pluginLifecycle");
    const id = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? COUNCIL_ID;
    const runner = new CouncilRunner(presets, runs, () => lifecycle?.retain(id) ?? (() => undefined));

    const focus = { name: "focus", description: "What the council should consider", type: "string", required: false } as const;
    const start: ICommandEntry = {
      kind: "action", access: "write", description: "Start a council in this chat.", modelInvocable: false,
      async handler(values, context) {
        try {
          const runId = await runner.start(portOf(context), {
            sessionId: context.sessionId,
            caller: AiCallerSchema.parse(context.caller),
            ...(typeof values.preset === "string" ? { presetId: values.preset } : {}),
            ...(typeof values.members === "number" ? { count: values.members } : {}),
            ...(typeof values.focus === "string" ? { focus: values.focus } : {}),
          });
          return { ok: true, message: "Council running", effects: [runId] };
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : "Unable to start Council." };
        }
      },
    };
    const configured: ICommandEntry = {
      ...start,
      arguments: [
        { name: "preset", description: "Council preset", type: "string", required: false },
        { name: "members", description: "Number of members", type: "number", required: false },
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
        ctx.commands.register(COUNCIL_ID, { ...start, arguments: [focus] }, ctx),
        ctx.commands.register("council:run", configured, ctx),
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
