import { FadeText } from "@/components/ui/fade-text";

import { InputGroupButton } from "@/components/ui/input-group";
import { PathKind, fileIconFor } from "../kinds/KindIcons";

import { STATUS_FOLDERS_CHIP } from "./ComposerCompact";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";
import { folderName } from "../settings/Folders";
import { folderTip, givenChipFolders, repoChipFolders, sessionChipFolders, useProjectRepos, useSessionFolders, useWorkspaceFolders } from "../settings/FolderLists";

// What the composer says of the folders the model's file tools can reach besides the session's own (docs/PLUGINS.md, "Folders you add"): one chip in the status row under the composer card, with the folder's name (or how many), and each folder with its access in the tooltip. Nothing when none is given or the list cannot be read
// (a host with no list, a token that may not read it). In a project the chip names only that project's folders (its repos), not every folder given to the model; elsewhere it names the
// folders given to every session. A click opens the Folders modal over the chat.

/** What the chip lists: a project's own folders in a project, else the workspace's. */
export function chipFolders<T>(projectId: string | null, workspace: readonly T[], repos: readonly T[]): readonly T[] {
  return projectId === null ? workspace : repos;
}

const FolderIcon = fileIconFor("", PathKind.Folder);

// A chat reads its own list (`session.folders.list`). A chat not started has no session id and no list yet: it shows the library, the list the chat will start from (the first read copies it).
export function FoldersChip({ sessionId, onOpen }: { sessionId: string | null; onOpen: () => void }) {
  const projectId = useSidebarProject();
  const library = useWorkspaceFolders({ enabled: projectId === null && sessionId === null, select: givenChipFolders });
  const chat = useSessionFolders(sessionId, { enabled: projectId === null, select: sessionChipFolders });
  const repos = useProjectRepos(projectId, { select: repoChipFolders });
  const folders = chipFolders(projectId, (sessionId === null ? library.data : chat.data) ?? [], repos.data ?? []);
  if (folders.length === 0) {
    return null;
  }
  const text = folders.length === 1 ? folderName(folders[0]!.path) : `${folders.length} folders`;
  const tip = folderTip(projectId, folders);
  return (
    <Tip label={tip}>
      <InputGroupButton type="button" size="xs" aria-label={`Folders the model can reach: ${folders.map((folder) => folder.path).join(", ")}`} data-slot="folders-chip" className={STATUS_FOLDERS_CHIP} onClick={onOpen}>
        <FolderIcon aria-hidden="true" />
        <FadeText>{text}</FadeText>
      </InputGroupButton>
    </Tip>
  );
}
