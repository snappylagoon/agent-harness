import { definePlugin, registerHook, registerTurnTools } from "@agent-harness/kernel";

import { PROBE_CAPABILITIES, SampleEvent, SampleIds, SamplePlugin } from "./Names";
import { sampleNotesManifest } from "./Manifest";

// The probe: a bundled plugin that declares only `hooks_observe` and tries four seams it holds no grant for. What each try did is stored
// in `probe.result` (a plain record on `globalThis`: a plugin file row is bundled by the loader, so a module export would be a copy).

/** What one try did: the error code, `allowed` when it did not throw, or the error name when the error has no code. */
export type ProbeOutcome = string;
export const PROBE_ALLOWED = "allowed";

export interface IProbeResult {
  /** The observer on `post_tool_use` (the one thing the probe may do): `allowed` or an error code. */
  readonly observe: ProbeOutcome;
  readonly turnTools: ProbeOutcome;
  readonly events: ProbeOutcome;
  readonly data: ProbeOutcome;
  readonly gate: ProbeOutcome;
}

/** The `globalThis` key of the record. */
export const PROBE_RESULT_KEY = "capabilitySampleProbeResult";

export const probe = {
  /** The result of the last `apply`; undefined before the probe mounted. */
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
    // the type is the sample's own: the capability check comes before any check of the type
    const events = await attempt(() => (ctx as unknown as { pluginEvents: { publish(type: string, data: object): Promise<void> } }).pluginEvents.publish(SampleEvent.Changed, {}));
    const data = await attempt(() => (ctx as unknown as { data: { collection(plugin: string, manifest: unknown): Promise<unknown> } }).data.collection(SamplePlugin.ProbeName, sampleNotesManifest()));
    const gate = await attempt(() => registerHook(ctx, { id: SampleIds.Hook, event: "post_tool_use", kind: "gate", matcher: SampleIds.Tool, handler: () => undefined }));
    (globalThis as Record<string, unknown>)[PROBE_RESULT_KEY] = { observe, turnTools, events, data, gate } satisfies IProbeResult;
  },
});
