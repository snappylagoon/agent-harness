import { createElement } from "react";
import type { ComponentType } from "react";
import { defineUiModule } from "@agent-harness/ui-sdk";
import type { UiPluginApi } from "@agent-harness/ui-sdk";

export type TaskBoardProps = { readonly api: UiPluginApi; readonly projectId: string };

export default function createTaskBoardPane(Board: ComponentType<TaskBoardProps>) {
  return defineUiModule((api) => createElement(TaskBoardPane, { api, Board }));
}

function TaskBoardPane({ api, Board }: { api: UiPluginApi; Board: ComponentType<TaskBoardProps> }) {
  const projectId = api.pane?.projectId ?? null;
  if (projectId === null) {
    return <p className="p-4 text-sm text-muted-foreground">Select a project to view its Task Board.</p>;
  }
  return <Board key={projectId} api={api} projectId={projectId} />;
}
