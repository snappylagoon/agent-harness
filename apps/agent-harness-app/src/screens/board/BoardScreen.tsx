import { useQuery } from "@tanstack/react-query";
import { ListTodoIcon } from "lucide-react";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { BoardView } from "../../features/board/BoardView";
import { useCurrentProject } from "../../features/sidebar/CurrentProject";

// The project board: every task of the current project (docs/APP.md, "Tasks (board)"). The UI says Tasks; code and wire say issue.

export function BoardScreen() {
  const client = useClient();
  const [projectId] = useCurrentProject();
  const project = useQuery({
    queryKey: keys.projects.get(projectId ?? ""),
    queryFn: () => client.projects.get({ projectId: projectId as string }),
    enabled: projectId !== null,
    retry: false,
  });
  return (
    <section aria-label="Tasks" className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4 sm:p-6">
      <h1 className="text-xl font-semibold">Tasks{project.data === undefined ? "" : ` · ${project.data.name}`}</h1>
      {projectId === null ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><ListTodoIcon /></EmptyMedia>
            <EmptyTitle>Select a project to see its tasks</EmptyTitle>
            <EmptyDescription>Choose a project in the selector at the bottom of the sidebar.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <BoardView key={projectId} scope={{ kind: "project", projectId }} title="Project tasks" />
      )}
    </section>
  );
}
