import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, ITraceStoreService } from "@agent-harness/kernel";

import { LocalTraceStore } from "@agent-harness/sessions/Trace";
import type { TraceSettings } from "@agent-harness/sessions/Trace";

export const TraceStoreOptionsSchema = z.strictObject({
  directory: z.string().min(1),
  flushSeconds: z.number().min(0).optional(),
});
export type TraceStoreOptions = z.input<typeof TraceStoreOptionsSchema>;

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

export function liveTrace(ctx: Context): TraceSettings | null {
  return (ctx.get("traceStore") as TraceStoreService | undefined)?.settings ?? null;
}

export default definePlugin<TraceStoreOptions>({
  name: "traceStore",
  capabilities: [],
  apply(ctx, options) {
    new TraceStoreService(ctx, options);
  },
});
