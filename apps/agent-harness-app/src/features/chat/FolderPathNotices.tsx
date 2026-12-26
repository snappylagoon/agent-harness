import { FolderPlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { folderName } from "../settings/Folders";
import { LinkScopeKind, PathPhase, visibleNotices } from "./FolderPaths";
import type { PathNotice } from "./FolderPaths";
import type { FolderPaths } from "./useFolderPaths";

const WHERE = { [LinkScopeKind.Workspace]: "the folders the model can reach", [LinkScopeKind.Project]: "this project's repos" } as const;
function Added({ notice, paths }: { notice: Extract<PathNotice, { phase: typeof PathPhase.Added }>; paths: FolderPaths }) {
  return <div role="status" data-slot="folder-added" data-path={notice.path} className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/40 px-2 py-1 text-xs"><FolderPlusIcon aria-hidden="true" className="size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate" title={notice.path}>Added <strong>{folderName(notice.path)}</strong> to {WHERE[notice.undo.scope.kind]}.{notice.problem === null ? null : <span className="ml-1 text-destructive">Could not undo: {notice.problem}</span>}</span><Button type="button" variant="outline" size="xs" onClick={() => void paths.undo(notice.undo)}>Undo</Button><Button type="button" variant="ghost" size="icon-xs" aria-label={`Dismiss: ${folderName(notice.path)} added`} onClick={() => paths.dismiss(notice.path)}><XIcon aria-hidden="true" /></Button></div>;
}
function Suggestion({ notice, paths }: { notice: Extract<PathNotice, { phase: typeof PathPhase.Suggested }>; paths: FolderPaths }) {
  const { inspection } = notice;
  const repo = inspection.kind === "git";
  return <div role="status" data-slot="folder-suggestion" data-path={notice.path} className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/40 px-2 py-1 text-xs"><FolderPlusIcon aria-hidden="true" className="size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate" title={inspection.path}>{repo ? <>Repository <strong>{inspection.name}</strong> · {inspection.path}{inspection.branch === null ? "" : ` · ${inspection.branch}`}</> : <>Folder <strong>{folderName(inspection.path)}</strong> · {inspection.path}</>}</span>{inspection.alreadyLinked ? <span>Already linked</span> : <Button type="button" variant="outline" size="xs" onClick={() => void paths.add(notice.path)}>{repo ? "Add repository" : "Add folder"}</Button>}<Button type="button" variant="ghost" size="xs" aria-label={`Not now: ${folderName(inspection.path)}`} onClick={() => paths.dismiss(notice.path)}>Not now</Button></div>;
}
export function FolderPathNotices({ paths }: { paths: FolderPaths }) {
  const shown = visibleNotices(paths.notices);
  if (shown.length === 0) return null;
  return <div data-slot="folder-path-notices" className="mb-2 flex flex-col gap-1.5">{shown.map((notice) => notice.phase === PathPhase.Added ? <Added key={notice.path} notice={notice} paths={paths} /> : notice.phase === PathPhase.Suggested ? <Suggestion key={notice.path} notice={notice} paths={paths} /> : notice.phase === PathPhase.Refused ? <div key={notice.path} role="alert" className="flex items-center gap-2 rounded-md border border-destructive bg-destructive/10 p-2 text-xs"><span className="min-w-0 flex-1">Folder not added: {notice.message}</span><Button type="button" variant="outline" size="xs" onClick={() => notice.inspection === undefined ? paths.suggest(`"${notice.path}"`) : void paths.add(notice.path)}>{notice.inspection === undefined ? "Try again" : "Retry"}</Button></div> : null)}</div>;
}
