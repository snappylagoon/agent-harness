import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/plugin-sdk";
import type { Context, ITenantService } from "@agent-harness/plugin-sdk";

export const DEFAULT_TENANT = "default";

export const TenantOptionsSchema = z.strictObject({ tenant: z.string().min(1).default(DEFAULT_TENANT) });
export type TenantOptions = z.input<typeof TenantOptionsSchema>;

export class TenantService extends Service implements ITenantService {
  readonly tenant: string;

  constructor(ctx: Context, options: TenantOptions = {}) {
    super(ctx, "tenant");
    this.tenant = TenantOptionsSchema.parse(options).tenant;
  }
}

export function liveTenant(ctx: Context): () => string {
  return () => ctx.get("tenant")?.tenant ?? DEFAULT_TENANT;
}

export default definePlugin<TenantOptions>({
  name: "tenant",
  capabilities: [],
  apply(ctx, options) {
    new TenantService(ctx, options);
  },
});
