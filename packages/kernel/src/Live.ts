import type { Context } from "@deepseek-ai/cordis";

import type { IClockService } from "./Entries";
import type { IRegistryChange } from "./Registry";

/**
 * Run `handler` whenever an entry of the registry `key` (or of any of several) is added or removed, for as long as `ctx` (the
 * plugin's context) lives: the listener is undone with the plugin, so it needs no cleanup. This is how a plugin follows a
 * registry it uses (a router that re-reads the providers, a catalogue view that refreshes): read the registry again in the
 * handler instead of capturing its contents at apply time.
 *
 * It is a listener, not a re-apply: the plugin keeps running and decides what to do. A plugin that wants to be applied again
 * on a change calls `ctx.fiber.restart()` from the handler (guard against its own registrations, which also emit).
 */
export function onRegistryChange(
  ctx: Context,
  key: string | readonly string[],
  handler: (change: IRegistryChange) => void,
): () => void {
  const keys = new Set(typeof key === "string" ? [key] : key);
  return ctx.on("registry/changed", (change) => {
    if (keys.has(change.registry)) {
      handler(change);
    }
  });
}

/**
 * A getter for a service that may be absent, or replaced while the plugin lives. `ctx.get("clock")` taken once in `apply`
 * keeps the provider of that moment; calling this getter at each use reaches whichever provider is mounted then.
 */
export function liveService<K extends keyof Context & string>(ctx: Context, key: K): () => Context[K] | undefined {
  return () => ctx.get(key) as Context[K] | undefined;
}

/**
 * The `clock` seam as it is at each call: a swapped clock plugin is followed without re-applying the plugin that holds this,
 * and with no clock mounted the system time is used.
 */
export function liveClock(ctx: Context): IClockService {
  const current = liveService(ctx, "clock");
  return {
    now: () => current()?.now() ?? new Date(),
    sleep: (seconds) => current()?.sleep(seconds) ?? new Promise<void>((done) => setTimeout(done, seconds * 1000)),
  };
}
