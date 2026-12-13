import { useLocalization } from "@agent-harness/i18n/react";
import { BoardView } from "./BoardView";

/** All real issues of a validated project, including issues without a session. */
export function ProjectTasksView({ projectId }: { projectId: string }) {
  const { engine } = useLocalization();
  return <div data-slot="project-tasks-body" className="flex min-h-0 min-w-0 flex-1 flex-col p-3"><BoardView key={projectId} scope={{ kind: "project", projectId }} title={engine.t("app.projects.tasksTitle")} /></div>;
}
