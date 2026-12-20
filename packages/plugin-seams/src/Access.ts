import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IAccessService } from "@agent-harness/kernel";

import { OwnerOnly, canConfigureTypes, projectAllowed } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { liveTenant } from "./Tenant";

export type AccessOptions = {
  readonly policy?: IAccessPolicy;
  readonly source?: () => IAccessPolicy;
};

export class AccessService extends Service implements IAccessService {
  constructor(
    ctx: Context,
    readonly policy: IAccessPolicy,
  ) {
    super(ctx, "access");
  }
}

export function liveAccess(ctx: Context): IAccessPolicy {
  const tenant = liveTenant(ctx);
  const fallback = new OwnerOnly(tenant);
  const current = (): IAccessPolicy => (ctx.get("access") as AccessService | undefined)?.policy ?? fallback;
  return {
    canView: (caller, session) => current().canView(caller, session),
    canRun: (caller, session) => current().canRun(caller, session),
    canAdmin: (caller, session) => current().canAdmin(caller, session),
    canViewIn: (caller, session, membership) => (current().canViewIn?.(caller, session, membership) ?? current().canView(caller, session)),
    canRunIn: (caller, session, membership) => (current().canRunIn?.(caller, session, membership) ?? current().canRun(caller, session)),
    canAdminIn: (caller, session, membership) => (current().canAdminIn?.(caller, session, membership) ?? current().canAdmin(caller, session)),
    canSearchMemory: (caller) => current().canSearchMemory(caller),
    canSearchHistory: (caller) => current().canSearchHistory(caller),
    canReadFull: (caller) => current().canReadFull(caller),
    canProject: (caller, project, action) => projectAllowed(current(), caller, project, action),
    canConfigureTypes: (caller) => canConfigureTypes(current(), caller),
    visibility: (caller) => current().visibility(caller),
  };
}

export default definePlugin<AccessOptions>({
  name: "access",
  capabilities: [],
  apply(ctx, options) {
    const policy = options.source?.() ?? options.policy;
    if (policy === undefined) {
      throw new Error("the access seam needs a `policy` (or a `source` that returns one)");
    }
    new AccessService(ctx, policy);
  },
});
