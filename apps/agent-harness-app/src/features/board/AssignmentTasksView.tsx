import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { useLocalization } from "@agent-harness/i18n/react";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";
import { FilterGroup } from "../settings/CollectionToolbar";
import { BoardView } from "./BoardView";
import { ASSIGNMENT_TASKS, issueNumberOf, subtreeOf, tasksScopeOf } from "./Board";
import type { BoardIssue, AssignmentTasksChoice } from "./Board";
import { ProjectTasksView } from "./ProjectTasksView";


const CHOICES = [{ value: ASSIGNMENT_TASKS.Own, label: "This assignment" }, { value: ASSIGNMENT_TASKS.Whole, label: "Whole chat" }] as const;

export function AssignmentTasksView({ rootId, ownNumber }: { rootId: string; ownNumber: number | null }) {
  const { engine } = useLocalization();
  const [choice, setChoice] = useState<AssignmentTasksChoice>(ASSIGNMENT_TASKS.Own);
  const scope = tasksScopeOf(true, ownNumber, choice);
  const select = useCallback((issues: BoardIssue[]) => (scope.kind === ASSIGNMENT_TASKS.Own ? subtreeOf(issues, scope.ownNumber) : issues), [scope.kind === ASSIGNMENT_TASKS.Own ? scope.ownNumber : null]);
  return (
    <div data-slot="project-tasks-body" data-tasks-scope={scope.kind} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3">
      {scope.kind === ASSIGNMENT_TASKS.Whole && !scope.switchable ? null : <FilterGroup<AssignmentTasksChoice> label="Tasks scope" value={scope.kind === ASSIGNMENT_TASKS.Own ? ASSIGNMENT_TASKS.Own : ASSIGNMENT_TASKS.Whole} onChange={setChoice} options={CHOICES} />}
      <BoardView key={scope.kind} scope={{ kind: "session", sessionId: rootId }} title={engine.t("app.projects.tasksTitle")} readOnly={scope.kind === ASSIGNMENT_TASKS.Whole} select={select} />
    </div>
  );
}

export function TasksForChat({ projectId, chatSessionId }: { projectId: string; chatSessionId: string | null }) {
  const client = useClient();
  const root = useRootScope(chatSessionId);
  const session = useQuery({ queryKey: keys.sessions.get(chatSessionId ?? ""), queryFn: () => client.sessions.get({ sessionId: chatSessionId as string }), enabled: chatSessionId !== null, retry: false });
  const isSubagent = (session.data?.session.parentSessionId ?? null) !== null;
  if (!isSubagent || !root.ready || root.rootId === null) {
    return <ProjectTasksView projectId={projectId} />;
  }
  return <AssignmentTasksView rootId={root.rootId} ownNumber={issueNumberOf(session.data?.session.labels)} />;
}
