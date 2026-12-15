import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon, Trash2Icon } from "lucide-react";
import { useEffect, useReducer, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { matchesSearch } from "./Collection";
import { FolderPickerEventKind, folderPickerReducer, initialPickerState } from "./FolderPickerState";
import { SharedFolderList } from "./SharedFolderList";
import { CollectionToolbar, useCollectionView } from "./CollectionToolbar";
import { REPO_KIND_LABEL, branchLine, projectsNotConfigured, NO_PROJECT_STORE, type RepoView } from "./Projects";
import { useProjectRepos } from "./FolderLists";
import { ScrollPages } from "./ScrollPages";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { repoDetailFields } from "./RepoDetail";

// The Folders modal of the composer in a project: the project's own folders (`projects.repos.*`), the ones its sessions may reach besides the project folder.
// There is no access to choose: a write in them asks first, as in the session's own folder. A chat has the chat list instead (`FoldersTab.tsx`).

/** What a row says about the folder: the branch of a git repo, the kind otherwise. */
const kindText = (repo: RepoView): string => (repo.kind === "git" ? branchLine(repo) : null) ?? REPO_KIND_LABEL[repo.kind];

export function AddProjectFolderForm({ projectId, onAdded }: { projectId: string; onAdded: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [path, setPath] = useState("");
  const [picker, dispatch] = useReducer(folderPickerReducer, projectId, initialPickerState);
  const shared = useQuery({ queryKey: keys.projects.sharedFolders(projectId), queryFn: async () => (await client.projects.folders.shared({ excludeProjectId: projectId })).items, retry: false });
  useEffect(() => {
    if (shared.isSuccess) {
      dispatch({ kind: FolderPickerEventKind.ListOk, items: shared.data, requestId: projectId });
    } else if (shared.isError) {
      dispatch({ kind: FolderPickerEventKind.ListError, message: messageOf(shared.error), requestId: projectId });
    }
  }, [shared.isSuccess, shared.isError, shared.data, shared.error, projectId]);
  const add = useMutation({
    mutationFn: async () => await client.projects.repos.add({ projectId, path: path.trim() }),
    onSuccess: async (added) => {
      notifySuccess(`Added ${added.path}`);
      setPath("");
      dispatch({ kind: FolderPickerEventKind.AddOk });
      await queries.invalidateQueries({ queryKey: keys.projects.repos(projectId) });
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      onAdded();
    },
    onError: (error) => dispatch({ kind: FolderPickerEventKind.AddError, message: messageOf(error) }),
  });
  const browse = async (): Promise<void> => {
    const chosen = await native.pickFolder();
    if (typeof chosen === "string") {
      setPath(chosen);
      dispatch({ kind: FolderPickerEventKind.EditPath, path: chosen });
    }
  };
  return (
    <form
      aria-label="Add a folder"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim() !== "") {
          add.mutate();
        }
      }}
    >
      <SharedFolderList
        state={picker}
        onPick={(chosen) => {
          setPath(chosen);
          dispatch({ kind: FolderPickerEventKind.Pick, path: chosen });
        }}
      />
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-folder-path">Folder</FieldLabel>
          <div className="flex gap-2">
            <Input id="project-folder-path" value={path} placeholder={String.raw`C:\Users\you\Documents\project`} autoComplete="off" onChange={(event) => {
                setPath(event.target.value);
                dispatch({ kind: FolderPickerEventKind.EditPath, path: event.target.value });
              }}
            />
            {native.canPickFolder() ? (
              <Button type="button" variant="outline" onClick={() => void browse()}>
                <FolderOpenIcon aria-hidden="true" data-icon="inline-start" />
                Browse
              </Button>
            ) : null}
          </div>
          <FieldDescription>The folder's full path on the machine the engine runs on. It must exist.</FieldDescription>
        </Field>
      </FieldGroup>
      {add.isError ? <div className="mt-3"><ProblemAlert message={messageOf(add.error)} /></div> : null}
      <Button type="submit" className="mt-3" disabled={add.isPending || path.trim() === ""}>
        {add.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
        Add folder
      </Button>
    </form>
  );
}

function RemoveButton({ repo, busy, onRemove }: { repo: RepoView; busy: boolean; onRemove: (repo: RepoView) => void }) {
  return (
    <Button type="button" size="sm" variant="outline" aria-label={`Remove ${repo.path}`} disabled={busy} onClick={() => onRemove(repo)}>
      <Trash2Icon aria-hidden="true" data-icon="inline-start" />
      Remove
    </Button>
  );
}

type Show = (repo: RepoView) => void;

/** The path as the one tab stop of its row or card: Enter opens the detail, as a click on the rest of the row does. */
function PathButton({ repo, onShow }: { repo: RepoView; onShow: Show }) {
  return (
    <button type="button" className="text-left font-mono text-xs font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(repo)}>
      {repo.path}
    </button>
  );
}

function FoldersTable({ repos, busy, onShow, onRemove }: { repos: readonly RepoView[]; busy: boolean; onShow: Show; onRemove: (repo: RepoView) => void }) {
  return (
    <Table aria-label="Project folders list">
      <TableHeader>
        <TableRow>
          <TableHead>Folder</TableHead>
          <TableHead>Branch</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {repos.map((repo) => (
          <TableRow key={repo.id} data-folder={repo.path} data-kind={repo.kind} onActivate={() => onShow(repo)}>
            <TableCell className="align-top whitespace-normal"><PathButton repo={repo} onShow={onShow} /></TableCell>
            <TableCell className="align-top text-xs">{kindText(repo)}</TableCell>
            <TableCell className="text-right align-top"><RemoveButton repo={repo} busy={busy} onRemove={onRemove} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function FoldersGrid({ repos, busy, onShow, onRemove }: { repos: readonly RepoView[]; busy: boolean; onShow: Show; onRemove: (repo: RepoView) => void }) {
  return (
    <CollectionGrid aria-label="Project folders grid">
      {repos.map((repo) => (
        <CollectionCard key={repo.id} data-folder={repo.path} data-kind={repo.kind} onActivate={() => onShow(repo)}>
          <PathButton repo={repo} onShow={onShow} />
          <Badge variant={repo.kind === "git" ? "secondary" : "outline"} className="w-fit">{kindText(repo)}</Badge>
          <div className="mt-auto flex justify-end"><RemoveButton repo={repo} busy={busy} onRemove={onRemove} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

export function ProjectFoldersTab({ projectId }: { projectId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("project-folders");
  const [adding, setAdding] = useState(false);
  const detail = useDetail<RepoView>();
  const list = useProjectRepos(projectId);
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.projects.repos(projectId) });
  const remove = useMutation({
    mutationFn: async (repo: RepoView) => await client.projects.repos.remove({ projectId, repoId: repo.id }),
    onSettled: async () => {
      await refresh();
      await queries.invalidateQueries({ queryKey: keys.projects.all });
    },
  });
  const unavailable = list.isError && projectsNotConfigured(list.error);
  const all = list.data ?? [];
  const shown = all.filter((repo) => matchesSearch(search, repo.path, repo.name));
  // a bounded column: the list scrolls in its own box (ScrollPages), so its header locks; the composer modal body around it would otherwise grow and scroll as a whole
  return (
    <section aria-label="Folders for this project" className="flex max-h-[min(60vh,28rem)] min-h-0 flex-col">
      <CollectionToolbar
        noun="folders"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="Add folder"
        onNew={() => setAdding(true)}
        newDisabled={unavailable}
        newHint={NO_PROJECT_STORE}
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
      />
      <p className="mb-2 text-sm text-muted-foreground">Writes in these folders ask first.</p>
      {list.isError ? <ProblemAlert message={unavailable ? NO_PROJECT_STORE : messageOf(list.error)} /> : null}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        all.length === 0 ? (
          <p className="text-sm text-muted-foreground">No folder yet. Use Add folder to give this project another one.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No folder matches.</p>
        ) : (
          <ScrollPages items={shown} resetKey={search}>
            {(visible) => (view === "list" ? <FoldersTable repos={visible} busy={remove.isPending} onShow={detail.show} onRemove={(repo) => remove.mutate(repo)} /> : <FoldersGrid repos={visible} busy={remove.isPending} onShow={detail.show} onRemove={(repo) => remove.mutate(repo)} />)}
          </ScrollPages>
        )
      ) : null}
      <DetailDialog
        open={detail.shown !== null}
        onOpenChange={(open) => (open ? undefined : detail.hide())}
        title={detail.shown?.name ?? ""}
        fields={detail.shown === null ? [] : repoDetailFields(detail.shown)}
      />
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a folder for this project</DialogTitle>
            <DialogDescription>The model can read it in this project, and a write there asks first. Keys and credentials in it stay unreadable.</DialogDescription>
          </DialogHeader>
          <AddProjectFolderForm projectId={projectId} onAdded={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
