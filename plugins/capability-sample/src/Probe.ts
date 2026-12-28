import { definePlugin, registerHook, registerTurnTools } from "@agent-harness/plugin-sdk";

import { PROBE_CAPABILITIES, SampleEvent, SampleIds, SamplePlugin } from "./Names";
import { sampleNotesManifest } from "./Manifest";


export type ProbeOutcome = string;
export const PROBE_ALLOWED = "allowed";

export interface IProbeResult {
  readonly observe: ProbeOutcome;
  readonly turnTools: ProbeOutcome;
  readonly events: ProbeOutcome;
  readonly data: ProbeOutcome;
  readonly gate: ProbeOutcome;
}

export const PROBE_RESULT_KEY = "capabilitySampleProbeResult";

export const probe = {
  get result(): IProbeResult | undefined {
    return (globalThis as Record<string, unknown>)[PROBE_RESULT_KEY] as IProbeResult | undefined;
  },
};

async function attempt(work: () => unknown): Promise<ProbeOutcome> {
  try {
    await work();
    return PROBE_ALLOWED;
  } catch (error) {
    const coded = (error as { code?: unknown } | null)?.code;
    return typeof coded === "string" ? coded : ((error as { name?: unknown } | null)?.name as string | undefined) ?? "error";
  }
}

export default definePlugin({
  name: SamplePlugin.ProbeName,
  inject: ["hooks", "turnTools"],
  capabilities: [...PROBE_CAPABILITIES],
  async apply(ctx) {
    const observe = await attempt(() =>
      registerHook(ctx, {
        id: SampleIds.Hook,
        event: "post_tool_use",
        kind: "observe",
        matcher: SampleIds.Tool,
        handler: () => undefined,
      }),
    );
    const turnTools = await attempt(() => registerTurnTools(ctx, { id: SampleIds.TurnTools, list: () => [], factory: async () => ({ tools: {} as never }) }));
    const events = await attempt(() => (ctx as unknown as { pluginEvents: { publish(type: string, data: object): Promise<void> } }).pluginEvents.publish(SampleEvent.Changed, {}));
    const data = await attempt(() => (ctx as unknown as { data: { collection(plugin: string, manifest: unknown): Promise<unknown> } }).data.collection(SamplePlugin.ProbeName, sampleNotesManifest()));
    const gate = await attempt(() => registerHook(ctx, { id: SampleIds.Hook, event: "post_tool_use", kind: "gate", matcher: SampleIds.Tool, handler: () => undefined }));
    (globalThis as Record<string, unknown>)[PROBE_RESULT_KEY] = { observe, turnTools, events, data, gate } satisfies IProbeResult;
  },
});
