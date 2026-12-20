import { FadeText } from "@/components/ui/fade-text";

import { InputGroupButton } from "@/components/ui/input-group";
import { PathKind, fileIconFor } from "../kinds/KindIcons";

import { STATUS_FOLDERS_CHIP } from "./ComposerCompact";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";
import { folderName } from "../settings/Folders";
import { folderTip, givenChipFolders, repoChipFolders, sessionChipFolders, useProjectRepos, useSessionFolders, useWorkspaceFolders } from "../settings/FolderLists";


export function chipFolders<T>(projectId: string | null, workspace: readonly T[], repos: readonly T[]): readonly T[] {
  return projectId === null ? workspace : repos;
}

const FolderIcon = fileIconFor("", PathKind.Folder);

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
