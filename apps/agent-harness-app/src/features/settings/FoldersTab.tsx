import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { folderAccessFor, loadPermissionChoice } from "../chat/PermissionMode";
import { ACCESS_LABEL, ACCESS_LEGEND, KIND_LABEL, type FolderAccess, type GivenFolder } from "./Folders";
import { useWorkspaceFolders } from "./FolderLists";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";

// The Folders tab of the settings screen: the folders given to the model's file tools besides each session's own (docs/PLUGINS.md, "Folders you add"), the same for
// every session. A folder is added by its path (the system dialog fills it in where the app has one), and each has an access: **Ask** (a write or an edit asks
// first, as in the session's own folder) or **Full** (it runs without asking). Reads there run unasked; keys and credentials stay unreadable.

type Show = (folder: GivenFolder) => void;

type Access = "all" | FolderAccess;
const ACCESS_FILTER: readonly { readonly value: Access; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "ask", label: "Ask" },
  { value: "full", label: "Full" },
];

/** A host with no folder list (no data folder for it) answers 501: the tab says so. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

function AccessSelect({ folder, disabled, onChange }: { folder: GivenFolder; disabled: boolean; onChange: (access: FolderAccess) => void }) {
  return (
    <NativeSelect size="sm" aria-label={`Access of ${folder.path}`} value={folder.access} disabled={disabled} onChange={(event) => onChange(event.target.value as FolderAccess)}>
      <option value="ask">{ACCESS_LABEL.ask}</option>
      <option value="full">{ACCESS_LABEL.full}</option>
    </NativeSelect>
  );
}

export function AddFolderForm({ onAdded }: { onAdded: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [path, setPath] = useState("");
  // a person who works in full access is offered the folder with full access too (`PermissionMode.ts`)
  const [access, setAccess] = useState<FolderAccess>(() => folderAccessFor(loadPermissionChoice()));
  // the engine also makes the folder a project (Coding with git, else Folder): the projects list is read again
  const add = useMutation({
    mutationFn: async () => await client.workspace.folders.add({ path: path.trim(), access }),
    onSuccess: async (added) => {
      notifySuccess(added.project === undefined ? `Added ${added.path}` : `Added ${added.path} as a ${KIND_LABEL[added.project.kind]} project`);
      setPath("");
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      await queries.invalidateQueries({ queryKey: keys.workspaceFolders });
      onAdded();
    },
  });
  const browse = async (): Promise<void> => {
    const chosen = await native.pickFolder();
    if (typeof chosen === "string") {
      setPath(chosen);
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
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="folder-path">Folder</FieldLabel>
          <div className="flex gap-2">
            <Input id="folder-path" value={path} placeholder={String.raw`C:\Users\you\Documents\project`} autoComplete="off" onChange={(event) => setPath(event.target.value)} />
            {native.canPickFolder() ? (
              <Button type="button" variant="outline" onClick={() => void browse()}>
                <FolderOpenIcon aria-hidden="true" data-icon="inline-start" />
                Browse
              </Button>
            ) : null}
          </div>
          <FieldDescription>The folder's full path on the machine the engine runs on. It must exist.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="folder-access">What the model may do there</FieldLabel>
          <NativeSelect id="folder-access" value={access} onChange={(event) => setAccess(event.target.value as FolderAccess)}>
            <option value="ask">{ACCESS_LABEL.ask}</option>
            <option value="full">{ACCESS_LABEL.full}</option>
          </NativeSelect>
          <FieldDescription>{ACCESS_LEGEND[access]}</FieldDescription>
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

/** The path as the one tab stop of its row or card: Enter opens the detail, as a click on the rest of the row does. */
function PathButton({ folder, onShow }: { folder: GivenFolder; onShow: Show }) {
  return (
    <button type="button" className="text-left font-mono text-xs font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(folder)}>
      {folder.path}
    </button>
  );
}

function FoldersTable({ folders, busy, onShow, onAccess, onRemove }: { folders: readonly GivenFolder[]; busy: boolean; onShow: Show; onAccess: (folder: GivenFolder, access: FolderAccess) => void; onRemove: (folder: GivenFolder) => void }) {
  return (
    <Table aria-label="Folders list">
      <TableHeader>
        <TableRow>
          <TableHead>Folder</TableHead>
          <TableHead>Access</TableHead>
          <TableHead>Project</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {folders.map((folder) => (
          <TableRow key={folder.path} data-folder={folder.path} data-access={folder.access} onActivate={() => onShow(folder)}>
            <TableCell className="align-top whitespace-normal"><PathButton folder={folder} onShow={onShow} /></TableCell>
            <TableCell className="align-top"><AccessSelect folder={folder} disabled={busy} onChange={(access) => onAccess(folder, access)} /></TableCell>
            <TableCell className="align-top text-sm" data-project-kind={folder.project?.kind ?? "none"}>{folder.project === undefined ? "—" : KIND_LABEL[folder.project.kind]}</TableCell>
            <TableCell className="text-right align-top">
              <Button type="button" size="sm" variant="outline" aria-label={`Remove ${folder.path}`} disabled={busy} onClick={() => onRemove(folder)}>
                <Trash2Icon aria-hidden="true" data-icon="inline-start" />
                Remove
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function FoldersGrid({ folders, busy, onShow, onAccess, onRemove }: { folders: readonly GivenFolder[]; busy: boolean; onShow: Show; onAccess: (folder: GivenFolder, access: FolderAccess) => void; onRemove: (folder: GivenFolder) => void }) {
  return (
    <CollectionGrid aria-label="Folders grid">
      {folders.map((folder) => (
        <CollectionCard key={folder.path} data-folder={folder.path} data-access={folder.access} onActivate={() => onShow(folder)}>
          <PathButton folder={folder} onShow={onShow} />
          <div className="flex flex-wrap gap-1">
            <Badge variant={folder.access === "full" ? "outline" : "secondary"} className="w-fit">{ACCESS_LABEL[folder.access]}</Badge>
            {folder.project === undefined ? null : <Badge variant="outline" className="w-fit">{KIND_LABEL[folder.project.kind]}</Badge>}
          </div>
          <div className="mt-auto flex items-center justify-between gap-2">
            <AccessSelect folder={folder} disabled={busy} onChange={(access) => onAccess(folder, access)} />
            <Button type="button" size="sm" variant="outline" aria-label={`Remove ${folder.path}`} disabled={busy} onClick={() => onRemove(folder)}>
              <Trash2Icon aria-hidden="true" data-icon="inline-start" />
              Remove
            </Button>
          </div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

export function FoldersTab() {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [access, setAccess] = useState<Access>("all");
  const [view, setView] = useCollectionView("folders");
  const [adding, setAdding] = useState(false);
  const detail = useDetail<GivenFolder>();
  const list = useWorkspaceFolders();
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.workspaceFolders });
  const change = useMutation({
    mutationFn: async (input: { readonly folder: GivenFolder; readonly access: FolderAccess } | { readonly folder: GivenFolder; readonly remove: true }) =>
      "remove" in input ? await client.workspace.folders.remove({ path: input.folder.path }) : await client.workspace.folders.add({ path: input.folder.path, access: input.access }),
    onSettled: () => void refresh(),
  });
  const unavailable = list.isError && notConfigured(list.error);
  const all = list.data ?? [];
  const shown = all.filter((folder) => (access === "all" || folder.access === access) && matchesSearch(search, folder.path, folder.access));
  return (
    <section aria-label="Folders for the model">
      <CollectionToolbar
        noun="folders"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="Add folder"
        onNew={() => setAdding(true)}
        newDisabled={unavailable}
        newHint="This engine keeps no list of folders"
        onRefresh={() => void refresh()}
        refreshing={list.isFetching}
        filters={<FilterGroup label="Access" options={ACCESS_FILTER} value={access} onChange={setAccess} />}
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Folders are not set up" message="This engine keeps no list of folders for the file tools: start it with a data folder (--workspace-folders or AGENT_HARNESS_DATA_DIR)." />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {change.isError ? <ProblemAlert message={messageOf(change.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        all.length === 0 ? (
          <p className="text-sm text-muted-foreground">No folder yet. The model works only in its own folder for each session. Use Add folder to give it another one.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No folder matches.</p>
        ) : (
          <ScrollPages items={shown} resetKey={`${search}|${access}`}>
            {(visible) => {
              const onAccess = (folder: GivenFolder, next: FolderAccess): void => change.mutate({ folder, access: next });
              const onRemove = (folder: GivenFolder): void => change.mutate({ folder, remove: true });
              return view === "list" ? <FoldersTable folders={visible} busy={change.isPending} onShow={detail.show} onAccess={onAccess} onRemove={onRemove} /> : <FoldersGrid folders={visible} busy={change.isPending} onShow={detail.show} onAccess={onAccess} onRemove={onRemove} />;
            }}
          </ScrollPages>
        )
      ) : null}
      <DetailDialog
        open={detail.shown !== null}
        onOpenChange={(open) => (open ? undefined : detail.hide())}
        title={detail.shown?.path ?? ""}
        fields={detail.shown === null ? [] : [
          { label: "Path", value: detail.shown.path, mono: true, copy: true, wide: true },
          { label: "Access", value: ACCESS_LABEL[detail.shown.access] },
          { label: "Project kind", value: detail.shown.project === undefined ? "No project" : KIND_LABEL[detail.shown.project.kind] },
        ]}
      />
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a folder for the model</DialogTitle>
            <DialogDescription>The model can read it in every session, and write in it as the access says. Keys and credentials in it stay unreadable.</DialogDescription>
          </DialogHeader>
          <AddFolderForm onAdded={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
