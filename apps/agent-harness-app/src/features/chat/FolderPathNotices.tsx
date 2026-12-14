import { FolderPlusIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ProblemAlert } from "@/components/ProblemAlert";

import { folderName } from "../settings/Folders";
import { LinkScopeKind, PathPhase, visibleNotices } from "./FolderPaths";
import type { PathNotice } from "./FolderPaths";
import type { FolderPaths } from "./useFolderPaths";

// What the composer says of the folder paths it found (FolderPaths.ts): a folder added says where (this chat's file tools, or the project) with Undo and a close button, a
// folder the host refused says why. Nothing for a path that is a file, is missing or was reachable already. A notice is a status, never a dialog: it does not hold the message.

const WHERE = { [LinkScopeKind.Workspace]: "the folders the model can reach", [LinkScopeKind.Project]: "this project's repos" } as const;

function Added({ notice, paths }: { notice: Extract<PathNotice, { phase: typeof PathPhase.Added }>; paths: FolderPaths }) {
  return (
    <div role="status" data-slot="folder-added" data-path={notice.path} className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/40 px-2 py-1 text-xs">
      <FolderPlusIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={notice.path}>
        Added <strong>{folderName(notice.path)}</strong> to {WHERE[notice.undo.scope.kind]}.
        {notice.problem === null ? null : <span className="ml-1 text-destructive">Could not undo: {notice.problem}</span>}
      </span>
      <Button type="button" variant="outline" size="xs" onClick={() => void paths.undo(notice.undo)}>
        Undo
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={`Dismiss: ${folderName(notice.path)} added`} onClick={() => paths.dismiss(notice.path)}>
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

export function FolderPathNotices({ paths }: { paths: FolderPaths }) {
  const shown = visibleNotices(paths.notices);
  if (shown.length === 0) {
    return null;
  }
  return (
    <div data-slot="folder-path-notices" className="mb-2 flex flex-col gap-1.5">
      {shown.map((notice) =>
        notice.phase === PathPhase.Added ? (
          <Added key={notice.path} notice={notice} paths={paths} />
        ) : notice.phase === PathPhase.Refused ? (
          <ProblemAlert key={notice.path} title={`Folder not added: ${folderName(notice.path)}`} message={notice.message} />
        ) : null,
      )}
    </div>
  );
}
