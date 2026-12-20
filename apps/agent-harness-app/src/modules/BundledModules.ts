import { registerBundledUiModule } from "./Loader";

export function registerBundledUiModules(): void {
  registerBundledUiModule("task-board", "dist/index.js", () => import("@agent-harness/plugin-task-board/ui") as Promise<Readonly<Record<string, unknown>>>);
}
