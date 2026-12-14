import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { useLocalization } from "@agent-harness/i18n/react";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";
import { FilterGroup } from "../settings/CollectionToolbar";
import { BoardView } from "./BoardView";
import { DELEGATE_TASKS, issueNumberOf, subtreeOf, tasksScopeOf } from "./Board";
import type { BoardIssue, DelegateTasksChoice } from "./Board";
import { ProjectTasksView } from "./ProjectTasksView";

// The Tasks view of a chat that is a sub-agent: its own task (and the tasks below it) by default, the whole chat's board read-only on request
// (docs/specs/SUBAGENT_UX_PLAN.md, 4C). The root comes from the one helper (`useRootScope`); the issues are the root chat's.

const CHOICES = [{ value: DELEGATE_TASKS.Own, label: "This agent" }, { value: DELEGATE_TASKS.Whole, label: "Whole chat" }] as const;

/** The board of a delegate: `ownNumber` is the issue its session label names (null when it has none). */
export function DelegateTasksView({ rootId, ownNumber }: { rootId: string; ownNumber: number | null }) {
  const { engine } = useLocalization();
  const [choice, setChoice] = useState<DelegateTasksChoice>(DELEGATE_TASKS.Own);
  const scope = tasksScopeOf(true, ownNumber, choice);
  const select = useCallback((issues: BoardIssue[]) => (scope.kind === DELEGATE_TASKS.Own ? subtreeOf(issues, scope.ownNumber) : issues), [scope.kind === DELEGATE_TASKS.Own ? scope.ownNumber : null]);
  return (
    <div data-slot="project-tasks-body" data-tasks-scope={scope.kind} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3">
      {scope.kind === DELEGATE_TASKS.Whole && !scope.switchable ? null : <FilterGroup<DelegateTasksChoice> label="Tasks scope" value={scope.kind === DELEGATE_TASKS.Own ? DELEGATE_TASKS.Own : DELEGATE_TASKS.Whole} onChange={setChoice} options={CHOICES} />}
      <BoardView key={scope.kind} scope={{ kind: "session", sessionId: rootId }} title={engine.t("app.projects.tasksTitle")} readOnly={scope.kind === DELEGATE_TASKS.Whole} select={select} />
    </div>
  );
}

/** The Tasks pane of a project: the whole project, or the delegate view when the chat in front is a sub-agent. A root chat (or none) shows the project as before. */
export function TasksForChat({ projectId, chatSessionId }: { projectId: string; chatSessionId: string | null }) {
  const client = useClient();
  const root = useRootScope(chatSessionId);
  const session = useQuery({ queryKey: keys.sessions.get(chatSessionId ?? ""), queryFn: () => client.sessions.get({ sessionId: chatSessionId as string }), enabled: chatSessionId !== null, retry: false });
  const isDelegate = (session.data?.session.parentSessionId ?? null) !== null;
  if (!isDelegate || !root.ready || root.rootId === null) {
    return <ProjectTasksView projectId={projectId} />;
  }
  return <DelegateTasksView rootId={root.rootId} ownNumber={issueNumberOf(session.data?.session.labels)} />;
}
