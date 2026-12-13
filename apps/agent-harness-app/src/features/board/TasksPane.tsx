import { useQuery } from "@tanstack/react-query";
import { ListTodoIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";
import { issueNumberOf, subtreeOf } from "./Board";
import type { BoardIssue } from "./Board";
import { BoardView } from "./BoardView";

// The Tasks of a session (docs/specs/SUBAGENT_UX_PLAN.md, 4). Every issue of a chat tree is filed under the ROOT chat, so the board is always the root's
// (`useRootScope` finds it, and the project through it, also for an old delegate with no binding of its own). A root chat sees and edits all of it.
// A delegate with an issue (label `issue=N`) sees its own issue and what is below it ("This agent", editable) or, by the toggle, the whole chat read-only;
// one without an issue sees the whole chat read-only.

/** What the Tasks of `sessionId` show: the root chat's id, whether a project is bound, and the number of the delegate's own issue (null for a root or a delegate with none). */
export function useTasksScope(sessionId: string): { rootId: string | null; projectId: string | null; ready: boolean; ownNumber: number | null; isDelegate: boolean } {
  const client = useClient();
  const root = useRootScope(sessionId);
  const own = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), retry: false });
  const isDelegate = root.rootId !== null && root.rootId !== sessionId;
  return { ...root, ready: root.ready && !own.isPending, ownNumber: isDelegate ? issueNumberOf(own.data?.session.labels) : null, isDelegate };
}

/** The issues of the delegate's own subtree, or all of them when it has no issue number. */
export const ownIssues = (ownNumber: number | null) => (issues: BoardIssue[]): BoardIssue[] => (ownNumber === null ? issues : subtreeOf(issues, ownNumber));

const MODES = [
  { value: "own", label: "This agent" },
  { value: "chat", label: "Whole chat" },
] as const;

/** The Tasks tab: the board of this chat or, for a delegate, of its own issue or the whole chat read-only; tasks belong to a project, so a chat with none says so. */
export function TasksPane({ sessionId }: { sessionId: string }) {
  const scope = useTasksScope(sessionId);
  const [mode, setMode] = useState<(typeof MODES)[number]["value"]>("own");
  const select = useMemo(() => ownIssues(scope.ownNumber), [scope.ownNumber]);
  if (!scope.ready) {
    return null;
  }
  if (scope.projectId === null || scope.rootId === null) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><ListTodoIcon /></EmptyMedia>
          <EmptyTitle>Tasks need a project</EmptyTitle>
          <EmptyDescription>Select or create a project to give this chat a task board.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const own = scope.ownNumber !== null && mode === "own";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4 sm:p-6">
      {scope.ownNumber === null ? null : (
        <div role="group" aria-label="Tasks shown" className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0">
          {MODES.map((one) => (
            <Button key={one.value} type="button" size="sm" variant={mode === one.value ? "secondary" : "outline"} aria-pressed={mode === one.value} onClick={() => setMode(one.value)}>
              {one.label}
            </Button>
          ))}
        </div>
      )}
      <BoardView
        key={own ? "own" : "chat"}
        scope={{ kind: "session", sessionId: scope.rootId }}
        title={scope.isDelegate ? (own ? "This agent" : "Whole chat") : "This chat"}
        showTitle
        readOnly={scope.isDelegate && !own}
        {...(own ? { select } : {})}
      />
    </div>
  );
}
