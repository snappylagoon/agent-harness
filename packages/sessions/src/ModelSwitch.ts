
import { HOOK_DEFAULT_TENANT, HookEvent, ModelSwitchReason, TurnHooks } from "@agent-harness/agent";
import { isResolvedModel, resolvedAddress } from "@agent-harness/core";
import type { SessionEnv } from "./services/Support";

export type ModelSwitchScope = {
  readonly sessionId: string | null;
  readonly tenant: string | null;
  readonly turnId: string | null;
  readonly sessionType: string | null;
};

export type ModelSwitch = {
  readonly from: string | null;
  readonly to: string;
  readonly reason: ModelSwitchReason;
};

export function turnSwitchReason(callNamed: string | null | undefined, model: string): ModelSwitchReason {
  return callNamed === model ? ModelSwitchReason.PerCall : ModelSwitchReason.SettingsUpdate;
}

export async function switchingModel<T>(
  env: SessionEnv,
  scope: ModelSwitchScope,
  change: ModelSwitch,
  apply: () => Promise<T> | T,
): Promise<T> {
  if (env.hooks === null || change.from === change.to) {
    return await apply();
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: scope.sessionId, tenant: scope.tenant ?? HOOK_DEFAULT_TENANT, turnId: scope.turnId },
    now: () => env.clock.now(),
  });
  const base = { from_model: change.from, to_model: change.to, reason: change.reason, session_type: scope.sessionType };
  hooks.emit(HookEvent.PreModelSwitch, base);
  const applied = await apply();
  hooks.emit(HookEvent.PostModelSwitch, { ...base, ...(await offeringOf(env, change.to)) });
  return applied;
}

async function offeringOf(env: SessionEnv, address: string): Promise<{ offering_id: string | null; price_known: boolean }> {
  try {
    const resolved = env.client !== null ? await env.client.resolve(address) : null;
    if (resolved !== null && isResolvedModel(resolved)) {
      return { offering_id: resolvedAddress(resolved), price_known: resolved.pricing !== undefined };
    }
  } catch {
  }
  return { offering_id: null, price_known: false };
}
