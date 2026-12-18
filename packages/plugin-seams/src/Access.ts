import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IAccessService } from "@agent-harness/kernel";

import { OwnerOnly, canConfigureTypes, projectAllowed } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { liveTenant } from "./Tenant";

export type AccessOptions = {
  /** Who may view, run and administer a session. A function-valued object: given from code, never from a file. */
  readonly policy?: IAccessPolicy;
  /** The policy as a function that returns it. The form the host uses: the plugin loader of the compiled app copies option values, so an instance would arrive without its methods. */
  readonly source?: () => IAccessPolicy;
};

/** The `access` seam. */
export class AccessService extends Service implements IAccessService {
  constructor(
    ctx: Context,
    readonly policy: IAccessPolicy,
  ) {
    super(ctx, "access");
  }
}

/**
 * The access policy as it is at each call. A lost `access` seam falls back to owner-only, bound even to the literal `default` tenant.
 */
export function liveAccess(ctx: Context): IAccessPolicy {
  const tenant = liveTenant(ctx);
  const fallback = new OwnerOnly(tenant);
  const current = (): IAccessPolicy => (ctx.get("access") as AccessService | undefined)?.policy ?? fallback;
  return {
    canView: (caller, session) => current().canView(caller, session),
    canRun: (caller, session) => current().canRun(caller, session),
    canAdmin: (caller, session) => current().canAdmin(caller, session),
    // the project-aware checks: the current policy's when it has them, else its plain ones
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

/** Plugin `access`: provides the `access` seam from the policy in its options (a host mounts it from code). */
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
