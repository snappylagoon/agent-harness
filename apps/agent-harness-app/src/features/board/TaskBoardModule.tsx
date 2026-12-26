import { useEffect } from "react";
import createTaskBoardPane from "@agent-harness/plugin-task-board/Pane";
import type { TaskBoardProps } from "@agent-harness/plugin-task-board/Pane";

import { ISSUE_STATE } from "./Board";
import { BoardView } from "./BoardView";
import { BoardClientProvider, type BoardClient } from "./BoardClient";
import { useIssues } from "./useBoard";
import "./TaskBoardModule.css";

function ProjectBoard({ api, projectId }: TaskBoardProps) {
  const scope = { kind: "project", projectId } as const;
  const issues = useIssues(scope);
  const open = issues.data?.filter(({ state }) => state !== ISSUE_STATE.Closed).length ?? 0;
  useEffect(() => api.pane?.setTitle(open > 0 ? "Tasks (" + open + ")" : "Tasks"), [api, open]);
  return <BoardView scope={scope} title="Tasks" />;
}

function BundledBoard(props: TaskBoardProps) {
  return (
    <BoardClientProvider value={props.api.client as unknown as BoardClient}>
      <div className="flex min-h-0 flex-1 flex-col p-3" data-task-board-plugin="true">
        <ProjectBoard {...props} />
      </div>
    </BoardClientProvider>
  );
}

export default createTaskBoardPane(BundledBoard);
