import type { Context } from "@deepseek-ai/cordis";
import { type FSWatcher, statSync, watch } from "node:fs";
import { basename, dirname, resolve } from "node:path";

declare module "@deepseek-ai/cordis" {
  interface Events {
    /** The kernel started or stopped watching (`kernel.watch()` / `kernel.unwatch()`). */
    "kernel/watching"(on: boolean): void;
  }
}

const WATCHING = Symbol.for("harness.kernel.watching");

/** The kernel's own: tell plugins whether files are being watched. */
export function setWatching(root: Context, on: boolean): void {
  (root as unknown as Record<symbol, boolean>)[WATCHING] = on;
  root.emit("kernel/watching", on);
}

export function isWatching(ctx: Context): boolean {
  return (ctx.root as unknown as Record<symbol, boolean | undefined>)[WATCHING] === true;
}

/**
 * Call `onChange` (debounced) when one of `targets` changes on disk, while the kernel is watching (`kernel.watch()`) and the
 * plugin lives. A target is a file or a folder (a folder: any change directly inside it). Used for data a plugin reads at
 * apply time that is not source code (a model catalogue, a folder of skills): the reloader only follows source files. The
 * usual `onChange` checks the new data and then `ctx.fiber.restart()`s the plugin.
 */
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
        // a target that is not there (yet) is not watched
      }
    }
  };
  ctx.effect(() => disarm);
  ctx.on("kernel/watching", (on) => (on ? arm() : disarm()));
  if (isWatching(ctx)) {
    arm();
  }
}
