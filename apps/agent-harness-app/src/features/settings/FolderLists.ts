import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { STALE_MS, keys } from "../../client/Query";
import type { FolderScope } from "@agent-harness/core/SessionFolders";

import { ACCESS_LABEL, type FolderAccess, type GivenFolder } from "./Folders";


export function useWorkspaceFolders<T = readonly GivenFolder[]>(options: { readonly enabled?: boolean; readonly select?: (items: readonly GivenFolder[]) => T } = {}) {
  const client = useClient();
  return useQuery({ queryKey: keys.workspaceFolders, enabled: options.enabled, queryFn: async () => (await client.workspace.folders.list({})).items, select: options.select, retry: false, staleTime: STALE_MS.slow });
}

type ProjectRepos = MethodResult<"projects.repos.list">["items"];

export function useProjectRepos<T = ProjectRepos>(
  projectId: string | null,
  options: { readonly select?: (items: ProjectRepos) => T } = {},
) {
  const client = useClient();
  return useQuery({
    queryKey: keys.projects.repos(projectId ?? ""),
    enabled: projectId !== null,
    queryFn: async () => (await client.projects.repos.list({ projectId: projectId as string })).items,
    select: options.select,
    retry: false,
    staleTime: STALE_MS.slow,
  });
}

export type ChipFolder = { readonly path: string; readonly access: FolderAccess | null };

export const givenChipFolders = (items: readonly GivenFolder[]): readonly ChipFolder[] => items.map((folder) => ({ path: folder.path, access: folder.access }));
export const repoChipFolders = (items: readonly { readonly path: string }[]): readonly ChipFolder[] => items.map((repo) => ({ path: repo.path, access: null }));

export function folderTip(projectId: string | null, folders: readonly ChipFolder[]): string {
  const list = folders.map((folder) => (folder.access === null ? folder.path : `${folder.path} (${ACCESS_LABEL[folder.access].toLowerCase()})`)).join("; ");
  return `${projectId === null ? "The model can also reach" : "This project's folders"}: ${list}`;
}

type SessionFolderList = MethodResult<"session.folders.list">;

export function useSessionFolders<T = SessionFolderList>(sessionId: string | null, options: { readonly enabled?: boolean; readonly select?: (list: SessionFolderList) => T } = {}) {
  const client = useClient();
  return useQuery({
    queryKey: keys.sessionFolders(sessionId ?? ""),
    enabled: sessionId !== null && options.enabled !== false,
    queryFn: async () => await client.session.folders.list({ sessionId: sessionId as string }),
    select: options.select,
    retry: false,
    staleTime: STALE_MS.slow,
  });
}

export const sessionChipFolders = (list: SessionFolderList): readonly ChipFolder[] => givenChipFolders(list.items);

export function useSessionFolderMutations(sessionId: string) {
  const client = useClient();
  const queries = useQueryClient();
  const refresh = async (): Promise<void> => {
    await queries.invalidateQueries({ queryKey: keys.sessionFolders(sessionId) });
    await queries.invalidateQueries({ queryKey: keys.workspaceFolders });
  };
  const run = async <R>(call: () => Promise<R>): Promise<R> => {
    try {
      return await call();
    } finally {
      await refresh();
    }
  };
  return {
    add: (path: string, access: FolderAccess, scope: FolderScope) => run(() => client.session.folders.add({ sessionId, path, access, scope })),
    remove: (path: string, scope: FolderScope) => run(() => client.session.folders.remove({ sessionId, path, scope })),
    setAccess: (path: string, access: FolderAccess, scope: FolderScope) => run(() => client.session.folders.setAccess({ sessionId, path, access, scope })),
    setProjectFolders: (enabled: boolean) => run(() => client.session.folders.setProjectFolders({ sessionId, enabled })),
  };
}
