/**
 * The session layer's `pre_model_switch` and `post_model_switch` (`docs/HOOKS.md`): the effective model of a session type
 * (a settings write) or of a turn (against the session's previous turn) is about to change, or did. Observe only, queued
 * through `env.hooks`; nothing is fired when the model address is the same, and nothing at all without hooks. Only the
 * model address leaves here, never another setting.
 */

import { HOOK_DEFAULT_TENANT, HookEvent, ModelSwitchReason, TurnHooks } from "@agent-harness/agent";
import { isResolvedModel, resolvedAddress } from "@agent-harness/core";
import type { SessionEnv } from "./services/Support";

/** Whom a model switch is about: a settings write has a type only, a turn has the session and the turn too. */
export type ModelSwitchScope = {
  readonly sessionId: string | null;
  /** Null: the type is shared, so the deployment's default tenant. */
  readonly tenant: string | null;
  readonly turnId: string | null;
  readonly sessionType: string | null;
};

export type ModelSwitch = {
  readonly from: string | null;
  readonly to: string;
  readonly reason: ModelSwitchReason;
};

/** The reason of a turn whose model differs from the previous turn's: the call named one itself, or the ladder changed. */
export function turnSwitchReason(callNamed: string | null | undefined, model: string): ModelSwitchReason {
  return callNamed === model ? ModelSwitchReason.PerCall : ModelSwitchReason.SettingsUpdate;
}

/**
 * Fire `pre_model_switch`, run `apply` (the change), then fire `post_model_switch` with the offering `to` resolves to and
 * whether it is priced. A switch whose two addresses are equal runs `apply` and fires nothing. Returns what `apply` returns.
 */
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

/** The offering an address resolves to and whether it has a price; none and unpriced when it does not resolve. */
async function offeringOf(env: SessionEnv, address: string): Promise<{ offering_id: string | null; price_known: boolean }> {
  try {
    const resolved = env.client !== null ? await env.client.resolve(address) : null;
    if (resolved !== null && isResolvedModel(resolved)) {
      return { offering_id: resolvedAddress(resolved), price_known: resolved.pricing !== undefined };
    }
  } catch {
    // the catalogue is down: a hook is told the offering is unknown, the change is not affected
  }
  return { offering_id: null, price_known: false };
}
