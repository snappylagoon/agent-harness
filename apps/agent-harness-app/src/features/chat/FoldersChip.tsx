import { useQuery } from "@tanstack/react-query";
import { FolderIcon } from "lucide-react";

import { InputGroupButton } from "@/components/ui/input-group";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";
import { ACCESS_LABEL, folderName } from "../settings/Folders";

// What the composer says of the folders the model's file tools can reach besides the session's own (docs/PLUGINS.md, "Folders you add"): one chip where the model
// selector was, with the folder's name (or how many), and each folder with its access in the tooltip. Nothing when none is given or the list cannot be read
// (a host with no list, a token that may not read it). In a project the chip names only that project's folders (its repos), not every folder given to the model; elsewhere it names the
// folders given to every session. A click opens the Folders modal over the chat.

/** What the chip lists: a project's own folders in a project, else the workspace's. */
export function chipFolders<T>(projectId: string | null, workspace: readonly T[], repos: readonly T[]): readonly T[] {
  return projectId === null ? workspace : repos;
}

export function FoldersChip({ onOpen }: { onOpen: () => void }) {
  const client = useClient();
  const projectId = useSidebarProject();
  const list = useQuery({ queryKey: keys.workspaceFolders, enabled: projectId === null, queryFn: async () => (await client.workspace.folders.list({})).items.map((folder) => ({ path: folder.path, access: folder.access as keyof typeof ACCESS_LABEL | null })), retry: false });
  const repos = useQuery({ queryKey: keys.projects.repos(projectId ?? ""), enabled: projectId !== null, queryFn: async () => (await client.projects.repos.list({ projectId: projectId as string })).items.map((repo) => ({ path: repo.path, access: null as keyof typeof ACCESS_LABEL | null })), retry: false });
  const folders = chipFolders(projectId, list.data ?? [], repos.data ?? []);
  if (folders.length === 0) {
    return null;
  }
  const text = folders.length === 1 ? folderName(folders[0]!.path) : `${folders.length} folders`;
  const tip = `${projectId === null ? "The model can also reach" : "This project's folders"}: ${folders.map((folder) => (folder.access === null ? folder.path : `${folder.path} (${ACCESS_LABEL[folder.access].toLowerCase()})`)).join("; ")}`;
  return (
    <Tip label={tip}>
      <InputGroupButton type="button" size="xs" aria-label={`Folders the model can reach: ${folders.map((folder) => folder.path).join(", ")}`} data-slot="folders-chip" onClick={onOpen}>
        <FolderIcon aria-hidden="true" />
        {text}
      </InputGroupButton>
    </Tip>
  );
}
