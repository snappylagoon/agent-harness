import type { Context } from "@deepseek-ai/cordis";

import type { IClockService } from "./Entries";
import type { IRegistryChange } from "./Registry";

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

export function liveService<K extends keyof Context & string>(ctx: Context, key: K): () => Context[K] | undefined {
  return () => ctx.get(key) as Context[K] | undefined;
}

export function liveClock(ctx: Context): IClockService {
  const current = liveService(ctx, "clock");
  return {
    now: () => current()?.now() ?? new Date(),
    sleep: (seconds) => current()?.sleep(seconds) ?? new Promise<void>((done) => setTimeout(done, seconds * 1000)),
  };
}

const moduleKey = Symbol.for("@agent-harness/kernel/rootModules");
export function setRootModules(root: Context, modules: Readonly<Record<string, object>>): () => void {
  const previous = Object.getOwnPropertyDescriptor(root, moduleKey);
  Object.defineProperty(root, moduleKey, { value: modules, configurable: true });
  return () => {
    if (Reflect.get(root, moduleKey) !== modules) return;
    if (previous === undefined) Reflect.deleteProperty(root, moduleKey);
    else Object.defineProperty(root, moduleKey, previous);
  };
}

export function modulesOf(ctx: Context): Readonly<Record<string, object>> {
  return Reflect.get(ctx.root ?? ctx, moduleKey) ?? {};
}
