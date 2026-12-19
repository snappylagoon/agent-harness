import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";

import {
  INITIAL_TASK_FOLDER_PICK,
  PROJECT_ROOT_LABEL,
  TASK_FOLDER_CHIP_SIZE,
  TASK_FOLDER_LABEL_CLASS,
  TaskFolderChipAction,
  TaskFolderChipKind,
  TaskFolderPickEventKind,
  reduceTaskFolderPick,
  taskFolderChipView,
  taskFolderIconTone,
} from "./TaskFolderChipState";
import type { TaskFolderPickEvent, TaskFolderPickState } from "./TaskFolderChipState";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";
import { FadeText } from "@/components/ui/fade-text";
import type { WorkspaceListItem } from "../workspaces/WorkspaceRows";

// The task folder chip of the composer footer (docs/APP.md, "The composer"). Only in a project. A new session picks "Project root" or a ready task folder;
// the pick is held here (one place) and read by the new-session landing. A started session can only Unbind, or Recreate a missing folder: the host has no
// method to rebind it. The state and the texts are in `TaskFolderChipState.ts`.

let pickState: TaskFolderPickState = INITIAL_TASK_FOLDER_PICK;
const listeners = new Set<() => void>();

/** Send one event to the pick of the new session. */
export function dispatchTaskFolderPick(event: TaskFolderPickEvent): void {
  const next = reduceTaskFolderPick(pickState, event);
  if (next === pickState) return;
  pickState = next;
  for (const listener of listeners) listener();
}

/** The task folder picked for the next new session, or null for the project root. */
export function useTaskFolderPick(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => pickState.pick,
  );
}

export function TaskFolderChip({ sessionId }: { sessionId: string | null }) {
  const client = useClient();
  const queries = useQueryClient();
  const projectId = useSidebarProject();
  const pick = useTaskFolderPick();
  const enabled = projectId !== null;
  const project = useQuery({ queryKey: keys.projects.get(projectId ?? ""), queryFn: () => client.projects.get({ projectId: projectId! }), enabled, retry: false });
  const list = useQuery({ queryKey: keys.projects.workspaces(projectId ?? ""), queryFn: () => client.projects.workspaces.list({ projectId: projectId! }), enabled, retry: false });
  const bound = useQuery({ queryKey: keys.sessions.project(sessionId ?? ""), queryFn: () => client.sessions.project.get({ sessionId: sessionId! }), enabled: sessionId !== null, retry: false });
  // the folders belong to one project, and a pick that left the list falls back to the project root
  useEffect(() => dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.ProjectChanged }), [projectId]);
  const readyNames = list.data?.items.filter((folder) => folder.phase === TaskFolderPhase.Ready).map((folder) => folder.name).join("\n");
  useEffect(() => {
    if (readyNames !== undefined) dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.FoldersChanged, names: readyNames === "" ? [] : readyNames.split("\n") });
  }, [readyNames]);
  if (projectId === null || project.data === undefined || list.data === undefined || (sessionId !== null && bound.data === undefined)) return null;
  const folders: readonly WorkspaceListItem[] = list.data.items;
  const view = taskFolderChipView({
    sessionId,
    project: { id: projectId, name: project.data.name },
    workspace: sessionId === null ? pick : (bound.data?.workspace ?? null),
    writer: bound.data?.writer ?? null,
    folders,
  });
  // A started session in the project root has nothing to pick and nothing to warn about, and the git branch chip says where it works: no chip.
  if (view === null || view.kind === TaskFolderChipKind.ProjectRoot) return null;

  const refresh = async (): Promise<void> => {
    await Promise.all([queries.invalidateQueries({ queryKey: keys.projects.all }), queries.invalidateQueries({ queryKey: keys.sessions.all })]);
  };
  const run = (work: () => Promise<unknown>) => () => void work().then(refresh, (error: unknown) => void notifyError(error));
  const choose = (name: string | null) => () => dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.Pick, name });

  const content = (
    <>
      <FolderIcon aria-hidden="true" className={taskFolderIconTone(view.kind)} />
      <FadeText className={TASK_FOLDER_LABEL_CLASS}>{view.label}</FadeText>
    </>
  );
  const props = { type: "button", size: "xs", className: TASK_FOLDER_CHIP_SIZE, "aria-label": view.ariaLabel, "data-slot": "task-folder-chip", "data-state": view.kind } as const;
  const button = <InputGroupButton {...props}>{content}</InputGroupButton>;
  if (view.actions.length === 0) return <Tip label={view.tip}>{button}</Tip>;

  const writerLine = view.kind === "read_only" ? <div className="px-2 py-1 text-xs text-muted-foreground">Written by session {view.writer}</div> : null;
  const ready = folders.filter((folder) => folder.phase === TaskFolderPhase.Ready);
  return (
    <DropdownMenu>
      <Tip label={view.kind === "read_only" ? `${view.tip} Writer: ${view.writer}.` : view.tip}>
        <DropdownMenuTrigger render={<InputGroupButton {...props} />}>{content}</DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start">
        {writerLine}
        {view.actions.includes(TaskFolderChipAction.Pick) ? (
          <>
            <DropdownMenuItem onClick={choose(null)}>{PROJECT_ROOT_LABEL}</DropdownMenuItem>
            {ready.map((folder) => (
              <DropdownMenuItem key={folder.name} onClick={choose(folder.name)}>
                {folder.name}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {sessionId !== null && view.actions.includes(TaskFolderChipAction.Recreate) && "folder" in view ? (
          <DropdownMenuItem onClick={run(() => client.projects.workspaces.recreate({ projectId, name: view.folder }))}>Recreate</DropdownMenuItem>
        ) : null}
        {sessionId !== null && view.actions.includes(TaskFolderChipAction.Unbind) ? <DropdownMenuItem onClick={run(() => client.sessions.project.unbind({ sessionId }))}>Unbind</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
