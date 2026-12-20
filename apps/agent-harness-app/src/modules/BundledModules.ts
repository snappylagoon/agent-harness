import { registerBundledUiModule } from "./Loader";

export function registerBundledUiModules(): void {
  registerBundledUiModule("task-board", "dist/index.js", () => import("../features/board/TaskBoardModule"));
}
