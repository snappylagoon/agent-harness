import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, ITenantService } from "@agent-harness/kernel";

/** The tenant a deployment uses when a tool or a call names none. A session keeps the tenant it was created with. */
export const DEFAULT_TENANT = "default";

export const TenantOptionsSchema = z.strictObject({ tenant: z.string().min(1).default(DEFAULT_TENANT) });
export type TenantOptions = z.input<typeof TenantOptionsSchema>;

/** The `tenant` seam. */
export class TenantService extends Service implements ITenantService {
  readonly tenant: string;

  constructor(ctx: Context, options: TenantOptions = {}) {
    super(ctx, "tenant");
    this.tenant = TenantOptionsSchema.parse(options).tenant;
  }
}

/** The deployment's tenant as it is now: the seam's, or `default` while none is mounted. */
export function liveTenant(ctx: Context): () => string {
  return () => ctx.get("tenant")?.tenant ?? DEFAULT_TENANT;
}

/** Plugin `tenant`: provides the `tenant` seam. */
export default definePlugin<TenantOptions>({
  name: "tenant",
  capabilities: [],
  apply(ctx, options) {
    new TenantService(ctx, options);
  },
});
