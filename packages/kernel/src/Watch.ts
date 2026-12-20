import type { Context } from "@deepseek-ai/cordis";
import { type FSWatcher, statSync, watch } from "node:fs";
import { basename, dirname, resolve } from "node:path";

declare module "@deepseek-ai/cordis" {
  interface Events {
    "kernel/watching"(on: boolean): void;
  }
}

const WATCHING = Symbol.for("harness.kernel.watching");

export function setWatching(root: Context, on: boolean): void {
  (root as unknown as Record<symbol, boolean>)[WATCHING] = on;
  root.emit("kernel/watching", on);
}

export function isWatching(ctx: Context): boolean {
  return (ctx.root as unknown as Record<symbol, boolean | undefined>)[WATCHING] === true;
}

export function watchFiles(ctx: Context, targets: readonly string[], onChange: () => void, debounceMs = 80): void {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  };
  const disarm = (): void => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  };
  const arm = (): void => {
    if (watchers.length > 0) {
      return;
    }
    for (const target of targets.map((one) => resolve(one))) {
      try {
        const isDirectory = statSync(target).isDirectory();
        const only = isDirectory ? undefined : basename(target);
        watchers.push(
          watch(isDirectory ? target : dirname(target), (_event, name) => {
            if (only === undefined || name === null || String(name) === only) {
              fire();
            }
          }),
        );
      } catch {
      }
    }
  };
  ctx.effect(() => disarm);
  ctx.on("kernel/watching", (on) => (on ? arm() : disarm()));
  if (isWatching(ctx)) {
    arm();
  }
}
