import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useReducer, useRef } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { FolderScope } from "@agent-harness/core/SessionFolders";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { LinkScopeKind, PathEventType, PathPhase, keyOf, linkPaths, pathsToCheck, reduceNotices, undoPath } from "./FolderPaths";
import type { FolderLinker, LinkScope, PathEvent, PathNotices, UndoRef } from "./FolderPaths";

// The folder paths of a composer (FolderPaths.ts) wired to the client: a chat gives the folder to its own list (`session.folders.add`, scope chat, access `ask`: writes still ask),
// a chat in a project links it as a repo of the project (`projects.repos.add`). Each goes through the host's own check, so a path that is a file or does not exist is refused
// there, not guessed here.

/**
 * The linker of a client: what `useFolderPaths` uses, and what a test can build over the demo backend. The chat scope is the chat's own list (`session.folders.*`, scope chat);
 * a chat with no session id yet (a draft) has no list, so it gives to the library, which the chat copies when it starts. The project scope is the project's repos.
 */
export function folderLinkerOf(client: AgentClient, sessionId: string | null = null): FolderLinker {
  return {
    async linked(scope) {
      if (scope.kind === LinkScopeKind.Project) {
        return (await client.projects.repos.list({ projectId: scope.projectId })).items.map((repo) => repo.path);
      }
      const items = sessionId === null ? (await client.workspace.folders.list({})).items : (await client.session.folders.list({ sessionId })).items;
      return items.map((folder) => folder.path);
    },
    async add(scope, path): Promise<UndoRef> {
      if (scope.kind === LinkScopeKind.Project) {
        const repo = await client.projects.repos.add({ projectId: scope.projectId, path });
        return { scope, path, repoId: repo.id };
      }
      const added = sessionId === null ? await client.workspace.folders.add({ path, access: "ask" }) : await client.session.folders.add({ sessionId, path, access: "ask", scope: FolderScope.Chat });
      return { scope, path: added.path };
    },
    async remove(undo) {
      if (undo.scope.kind === LinkScopeKind.Project) {
        if (undo.repoId !== undefined) {
          await client.projects.repos.remove({ projectId: undo.scope.projectId, repoId: undo.repoId });
        }
      } else if (sessionId === null) {
        await client.workspace.folders.remove({ path: undo.path });
      } else {
        await client.session.folders.remove({ sessionId, path: undo.path, scope: FolderScope.Chat });
      }
    },
  };
}

export type FolderPaths = {
  readonly notices: PathNotices;
  /** Look at the folder paths written in `text`: `pasted` for a paste (a path the person took back is asked anew), false for the message about to be sent. Resolves when each has an outcome. */
  readonly link: (text: string, pasted: boolean) => Promise<void>;
  /** Whether `link(text, false)` has anything to do: a path to look at, or work on the way. A send with nothing to wait for does not wait (not even a tick). */
  readonly waits: (text: string) => boolean;
  /** Give one folder (the one a `path` question was answered with); resolves when it has an outcome. */
  readonly linkOne: (path: string) => Promise<void>;
  readonly undo: (undo: UndoRef) => Promise<void>;
  readonly dismiss: (path: string) => void;
  /** Forget every notice (another session's composer). */
  readonly reset: () => void;
};

/** The scope a composer gives folders to: the project of the sidebar's route, else the chat's own list. */
export function useLinkScope(): LinkScope {
  const projectId = useSidebarProject();
  return useMemo<LinkScope>(() => (projectId === null ? { kind: LinkScopeKind.Workspace } : { kind: LinkScopeKind.Project, projectId }), [projectId]);
}

export function useFolderPaths(sessionId: string | null): FolderPaths {
  const client = useClient();
  const queries = useQueryClient();
  const scope = useLinkScope();
  const linker = useMemo(() => folderLinkerOf(client, sessionId), [client, sessionId]);
  const [notices, send] = useReducer(reduceNotices, [] as PathNotices);
  // the latest list, for a call that runs after an await
  const current = useRef(notices);
  current.current = notices;
  const emit = useCallback(
    (event: PathEvent): void => {
      current.current = reduceNotices(current.current, event);
      send(event);
    },
    [],
  );
  const refresh = useCallback(async (): Promise<void> => {
    await queries.invalidateQueries({ queryKey: keys.workspaceFolders });
    await queries.invalidateQueries({ queryKey: keys.sessionFoldersAll });
    await queries.invalidateQueries({ queryKey: keys.projects.all });
  }, [queries]);
  // the work is one line: a send waits for the paste before it, and the second path may lie inside the first
  const line = useRef<Promise<void>>(Promise.resolve());
  const working = useRef(0);
  const give = useCallback(
    (paths: readonly string[]): Promise<void> => {
      if (paths.length > 0) {
        // the paths are marked at once (before the line gets to them), so a second look does not repeat them
        for (const path of paths) {
          emit({ type: PathEventType.Detected, path });
        }
        working.current += 1;
        line.current = line.current.then(async () => {
          try {
            await linkPaths(linker, scope, paths, emit);
            await refresh();
          } finally {
            working.current -= 1;
          }
        });
      }
      return line.current;
    },
    [emit, linker, refresh, scope],
  );
  const reset = useCallback((): void => emit({ type: PathEventType.Reset }), [emit]);
  return {
    notices,
    link: (text, pasted) => give(pathsToCheck(current.current, text, pasted)),
    waits: (text) => working.current > 0 || pathsToCheck(current.current, text, false).length > 0,
    // a path the person picked in a dialog is the operating system's own, so it is not read for the Windows shapes of `pathsIn`
    linkOne: (path) => give(current.current.some((notice) => keyOf(notice.path) === keyOf(path) && notice.phase !== PathPhase.Undone) ? [] : [path]),
    undo: async (undo) => {
      await undoPath(linker, undo, emit);
      await refresh();
    },
    dismiss: (path) => emit({ type: PathEventType.Dismissed, path }),
    reset,
  };
}
