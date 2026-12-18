import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, ITraceStoreService } from "@agent-harness/kernel";

import { LocalTraceStore } from "@agent-harness/sessions/Trace";
import type { TraceSettings } from "@agent-harness/sessions/Trace";

/**
 * What a `traceStore` row says: the folder a turn's full event log is written under.
 *
 *     - id: trace
 *       module: "@agent-harness/plugin-seams/TraceStore"
 *       options: { directory: ./data/traces }
 */
export const TraceStoreOptionsSchema = z.strictObject({
  directory: z.string().min(1),
  /** The most a killed process loses, in seconds (the store's own default when left out). */
  flushSeconds: z.number().min(0).optional(),
});
export type TraceStoreOptions = z.input<typeof TraceStoreOptionsSchema>;

/** The `traceStore` seam. */
export class TraceStoreService extends Service implements ITraceStoreService {
  readonly settings: TraceSettings;

  constructor(ctx: Context, options: TraceStoreOptions) {
    super(ctx, "traceStore");
    const given = TraceStoreOptionsSchema.parse(options);
    this.settings = {
      store: new LocalTraceStore(given.directory),
      ...(given.flushSeconds === undefined ? {} : { flushSeconds: given.flushSeconds }),
    };
  }
}

/** The trace settings as they are now, or null (no trace) while no `traceStore` plugin is mounted. */
export function liveTrace(ctx: Context): TraceSettings | null {
  return (ctx.get("traceStore") as TraceStoreService | undefined)?.settings ?? null;
}

/** Plugin `traceStore`: provides the `traceStore` seam over a folder. */
export default definePlugin<TraceStoreOptions>({
  name: "traceStore",
  capabilities: [],
  apply(ctx, options) {
    new TraceStoreService(ctx, options);
  },
});
