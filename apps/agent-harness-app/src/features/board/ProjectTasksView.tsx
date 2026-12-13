import { BoardView } from "./BoardView";

/** All real issues of a validated project, including issues without a session. */
export function ProjectTasksView({ projectId }: { projectId: string }) {
  return <BoardView key={projectId} scope={{ kind: "project", projectId }} title="Project tasks" />;
}
