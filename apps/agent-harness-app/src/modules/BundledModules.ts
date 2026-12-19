import { registerBundledUiModule } from "./Loader";

/**
 * Registers isolated UI modules shipped with bundled core plugins so they load cleanly
 * through `ModuleEntry` without needing the desktop `agh-ui://` scheme handler.
 */
export function registerBundledUiModules(): void {
  registerBundledUiModule("task-board", "dist/index.js", () => import("@agent-harness/plugin-task-board/ui") as Promise<Readonly<Record<string, unknown>>>);
}
