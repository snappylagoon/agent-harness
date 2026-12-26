import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { AgentClient } from "@agent-harness/client-sdk";
import { FolderScope } from "@agent-harness/core/SessionFolders";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { LinkScopeKind, PathEventType, PathPhase, isInside, keyOf, linkPath, outcomeOfError, pathsToCheck, reduceNotices, undoPath } from "./FolderPaths";
import type { FolderLinker, Inspection, LinkScope, PathEvent, PathNotices, UndoRef } from "./FolderPaths";

export function folderLinkerOf(client: AgentClient, sessionId: string | null = null): FolderLinker {
  return {
    async linked(scope) {
      if (scope.kind === LinkScopeKind.Project) return (await client.projects.repos.list({ projectId: scope.projectId })).items.map((repo) => repo.path);
      const items = sessionId === null ? (await client.workspace.folders.list({})).items : (await client.session.folders.list({ sessionId })).items;
      return items.map((folder) => folder.path);
    },
    async inspect(scope, path): Promise<Inspection> {
      if (scope.kind === LinkScopeKind.Project) {
        const inspected = await client.projects.repos.inspect({ projectId: scope.projectId, path });
        if (inspected.alreadyLinked) return inspected;
        const folders = await this.linked(scope);
        return { ...inspected, alreadyLinked: folders.some((folder) => isInside(inspected.path, folder)) };
      }
      const reached = await this.linked(scope);
      return { path, kind: "folder", name: path.split(/[\/]/).filter(Boolean).pop() ?? path, gitRoot: null, branch: null, alreadyLinked: reached.some((folder) => isInside(path, folder)) };
    },
    async add(scope, path): Promise<UndoRef> {
      if (scope.kind === LinkScopeKind.Project) { const repo = await client.projects.repos.add({ projectId: scope.projectId, path }); return { scope, path, repoId: repo.id }; }
      const added = sessionId === null ? await client.workspace.folders.add({ path, access: "ask" }) : await client.session.folders.add({ sessionId, path, access: "ask", scope: FolderScope.Chat });
      return { scope, path: added.path };
    },
    async remove(undo) {
      if (undo.scope.kind === LinkScopeKind.Project) { if (undo.repoId !== undefined) await client.projects.repos.remove({ projectId: undo.scope.projectId, repoId: undo.repoId }); }
      else if (sessionId === null) await client.workspace.folders.remove({ path: undo.path });
      else await client.session.folders.remove({ sessionId, path: undo.path, scope: FolderScope.Chat });
    },
  };
}
export type FolderPaths = { readonly notices: PathNotices; readonly suggest: (text: string) => void; readonly add: (path: string) => Promise<void>; readonly undo: (undo: UndoRef) => Promise<void>; readonly dismiss: (path: string) => void; readonly reset: () => void };
export function useLinkScope(): LinkScope {
  const projectId = useSidebarProject();
  return useMemo<LinkScope>(() => projectId === null ? { kind: LinkScopeKind.Workspace } : { kind: LinkScopeKind.Project, projectId }, [projectId]);
}
export function useFolderPaths(sessionId: string | null): FolderPaths {
  const client = useClient(); const queries = useQueryClient(); const scope = useLinkScope();
  const linker = useMemo(() => folderLinkerOf(client, sessionId), [client, sessionId]);
  const [notices, send] = useReducer(reduceNotices, [] as PathNotices); const current = useRef(notices); current.current = notices;
  const generation = useRef(0); const pending = useRef(new Set<string>());
  const emit = useCallback((event: PathEvent): void => { current.current = reduceNotices(current.current, event); send(event); }, []);
  const refresh = useCallback(async (): Promise<void> => {
    await queries.invalidateQueries({ queryKey: keys.workspaceFolders }); await queries.invalidateQueries({ queryKey: keys.sessionFoldersAll });
    await queries.invalidateQueries({ queryKey: keys.sessions.workspaceAll }); await queries.invalidateQueries({ queryKey: keys.projects.all });
  }, [queries]);
  const reset = useCallback((): void => { generation.current += 1; pending.current.clear(); emit({ type: PathEventType.Reset }); }, [emit]);
  useEffect(() => { reset(); }, [scope, sessionId, reset]);
  const suggest = useCallback((text: string): void => {
    const run = generation.current;
    const paths = pathsToCheck(current.current, text, true);
    for (const notice of current.current) {
      if ((notice.phase === PathPhase.Checking || (notice.phase === PathPhase.Refused && notice.inspection === undefined)) && paths.some((path) => isInside(path, notice.path) && keyOf(path) !== keyOf(notice.path))) emit({ type: PathEventType.Pruned, path: notice.path });
    }
    for (const path of paths) {
      if (pending.current.has(keyOf(path))) continue;
      pending.current.add(keyOf(path)); emit({ type: PathEventType.Detected, path }); emit({ type: PathEventType.Started, path });
      void linker.inspect(scope, path).then((inspection) => {
        if (run === generation.current) emit({ type: PathEventType.Inspected, path, inspection });
      }, (error) => {
        if (run !== generation.current) return;
        const outcome = outcomeOfError(error);
        if (outcome.phase === PathPhase.NotAFolder) emit({ type: PathEventType.Settled, path, outcome });
        else emit({ type: PathEventType.InspectionFailed, path });
      }).finally(() => { if (run === generation.current) pending.current.delete(keyOf(path)); });
    }
  }, [emit, linker, scope]);
  const add = useCallback(async (path: string): Promise<void> => {
    const item = current.current.find((notice) => keyOf(notice.path) === keyOf(path));
    if (item === undefined || item.dismissed) return;
    const inspection = item.phase === PathPhase.Suggested || (item.phase === PathPhase.Refused && item.inspection !== undefined) ? item.inspection : undefined;
    if (inspection === undefined || inspection.alreadyLinked) return;
    const run = generation.current;
    await linkPath(linker, scope, inspection.path, (event) => {
      if (run === generation.current && event.type !== PathEventType.Reset) emit({ ...event, path });
    });
    if (run === generation.current) await refresh();
  }, [emit, linker, refresh, scope]);
  const undo = useCallback(async (ref: UndoRef): Promise<void> => {
    const item = current.current.find((notice) => notice.phase === PathPhase.Added && notice.undo === ref);
    if (!item) return;
    const run = generation.current;
    await undoPath(linker, ref, (event) => {
      if (run === generation.current && event.type !== PathEventType.Reset) emit({ ...event, path: item.path });
    });
    if (run === generation.current) await refresh();
  }, [emit, linker, refresh]);
  return { notices, suggest, add, undo, dismiss: (path) => emit({ type: PathEventType.Dismissed, path }), reset };
}
