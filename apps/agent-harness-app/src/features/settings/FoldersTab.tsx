import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";
import { FolderOrigin, FolderScope } from "@agent-harness/core/SessionFolders";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hashParam } from "../../lib/Hash";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { folderAccessFor, loadPermissionChoice } from "../chat/PermissionMode";
import { ACCESS_LABEL, ACCESS_LEGEND, ORIGIN_LABEL, type FolderAccess, type GivenFolder, type SessionFolder } from "./Folders";
import { useSessionFolderMutations, useSessionFolders, useWorkspaceFolders } from "./FolderLists";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { useResolvedSession } from "../navigation/WorkspaceNavigation";

// The Folders tab of the settings screen and the Folders modal of a chat: the folders given to the model's file tools besides each session's own (docs/PLUGINS.md,
// "Folders you add"). There are two lists, and one component shows either, by its source: the **Global** list (the library, `workspace.folders.*`: every new chat starts
// with a copy of it) and **this chat's** list (`session.folders.*`: the folders this chat reaches). A folder is added by its path (the system dialog fills it in where
// the app has one), and each has an access: **Ask** (a write or an edit asks first, as in the session's own folder) or **Full** (it runs without asking, an operator's
// choice). Reads there run unasked; keys and credentials stay unreadable. A chat with no session id yet (a draft) has no list of its own: it shows and writes the
// Global list, which the chat copies when it starts.

type Show = (folder: FolderRow) => void;

/** One row of either list: the library's rows carry no `origin`. */
type FolderRow = GivenFolder | SessionFolder;
const originOf = (folder: FolderRow): FolderOrigin | undefined => ("origin" in folder ? folder.origin : undefined);

type Access = "all" | FolderAccess;
const ACCESS_FILTER: readonly { readonly value: Access; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "ask", label: "Ask" },
  { value: "full", label: "Full" },
];

const NO_PROJECT_HINT = "This chat has no project";

/** A host with no folder list (no data folder for it) answers 501: the tab says so. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

/** What a row's controls may do: the list is a chat's (`chat`) or the library's, and each change names its scope (the library's list has only one). */
type RowActions = {
  readonly chat: boolean;
  readonly busy: boolean;
  readonly onShow: Show;
  readonly onAccess: (folder: FolderRow, access: FolderAccess, scope: FolderScope) => void;
  readonly onRemove: (folder: FolderRow, scope: FolderScope) => void;
};

/** The access of a row. In a chat's list it is this chat's; a row that is also Global has a second select that sets the Global list (the chats keep their copies). */
function AccessSelect({ folder, actions }: { folder: FolderRow; actions: RowActions }) {
  const inGlobal = actions.chat && originOf(folder) === FolderOrigin.Global;
  return (
    <div className="flex flex-wrap gap-1">
      <NativeSelect
        size="sm"
        aria-label={actions.chat ? `Access of ${folder.path} in this chat` : `Access of ${folder.path}`}
        title={actions.chat ? "Access in this chat" : undefined}
        value={folder.access}
        disabled={actions.busy}
        onChange={(event) => actions.onAccess(folder, event.target.value as FolderAccess, FolderScope.Chat)}
      >
        <option value="ask">{ACCESS_LABEL.ask}</option>
        <option value="full">{ACCESS_LABEL.full}</option>
      </NativeSelect>
      {inGlobal ? (
        <NativeSelect size="sm" aria-label={`Access of ${folder.path} in Global`} title="Access in the Global list" value="" disabled={actions.busy} onChange={(event) => actions.onAccess(folder, event.target.value as FolderAccess, FolderScope.Global)}>
          <option value="" disabled>Set in Global…</option>
          <option value="ask">{ACCESS_LABEL.ask}</option>
          <option value="full">{ACCESS_LABEL.full}</option>
        </NativeSelect>
      ) : null}
    </div>
  );
}

/** Remove. A row that is also Global is taken out of this chat (its own action) or out of the Global list (the chats keep their copies). */
function RemoveButtons({ folder, actions }: { folder: FolderRow; actions: RowActions }) {
  const inGlobal = actions.chat && originOf(folder) === FolderOrigin.Global;
  return (
    <div className="flex flex-wrap justify-end gap-1">
      <Button type="button" size="sm" variant="outline" aria-label={inGlobal ? `Remove ${folder.path} from this chat` : `Remove ${folder.path}`} disabled={actions.busy} onClick={() => actions.onRemove(folder, FolderScope.Chat)}>
        <Trash2Icon aria-hidden="true" data-icon="inline-start" />
        {inGlobal ? "Remove from this chat" : "Remove"}
      </Button>
      {inGlobal ? (
        <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${folder.path} from Global`} title="Chats keep their copies" disabled={actions.busy} onClick={() => actions.onRemove(folder, FolderScope.Global)}>
          Remove from Global
        </Button>
      ) : null}
    </div>
  );
}

/** Where a row of a chat's list comes from: the Global list (also in the library) or this chat only. */
function OriginBadge({ folder }: { folder: FolderRow }) {
  const origin = originOf(folder);
  return origin === undefined ? null : (
    <Badge variant={origin === FolderOrigin.Global ? "secondary" : "outline"} className="w-fit" data-origin={origin}>
      {ORIGIN_LABEL[origin]}
    </Badge>
  );
}

/** The scope options of the add form: this chat only (the default), or Global (the library and this chat). */
const SCOPE_OPTIONS: readonly { readonly value: FolderScope; readonly label: string }[] = [
  { value: FolderScope.Chat, label: "This chat only" },
  { value: FolderScope.Global, label: "Global (every new chat, and this chat)" },
];

/** The add form. With a `sessionId` it asks where to add (this chat only, by default); with none (the Global section, or a draft) it writes the library only. */
export function AddFolderForm({ onAdded, sessionId = null }: { onAdded: () => void; sessionId?: string | null }) {
  const client = useClient();
  const queries = useQueryClient();
  const chatList = useSessionFolderMutations(sessionId ?? "");
  const [path, setPath] = useState("");
  // a person who works in full access is offered the folder with full access too (`PermissionMode.ts`)
  const [access, setAccess] = useState<FolderAccess>(() => folderAccessFor(loadPermissionChoice()));
  const [scope, setScope] = useState<FolderScope>(FolderScope.Chat);
  const add = useMutation({
    mutationFn: async () => (sessionId === null ? await client.workspace.folders.add({ path: path.trim(), access }) : await chatList.add(path.trim(), access, scope)),
    onSuccess: async (added) => {
      notifySuccess(`Added ${added.path}`);
      setPath("");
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
        {sessionId === null ? null : (
          <Field>
            <FieldLabel htmlFor="folder-scope">Where to add it</FieldLabel>
            <NativeSelect id="folder-scope" value={scope} onChange={(event) => setScope(event.target.value as FolderScope)}>
              {SCOPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </NativeSelect>
            <FieldDescription>{scope === FolderScope.Chat ? "Only this chat reaches it. A new chat does not get it." : "It joins the Global list, which every new chat starts with, and this chat's list."}</FieldDescription>
          </Field>
        )}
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
function PathButton({ folder, onShow }: { folder: FolderRow; onShow: Show }) {
  return (
    <button type="button" className="text-left font-mono text-xs font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(folder)}>
      {folder.path}
    </button>
  );
}

function FoldersTable({ folders, actions }: { folders: readonly FolderRow[]; actions: RowActions }) {
  return (
    <Table aria-label="Folders list">
      <TableHeader>
        <TableRow>
          <TableHead>Folder</TableHead>
          <TableHead>Access</TableHead>
          {actions.chat ? <TableHead>List</TableHead> : null}
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {folders.map((folder) => (
          <TableRow key={folder.path} data-folder={folder.path} data-access={folder.access} onActivate={() => actions.onShow(folder)}>
            <TableCell className="align-top whitespace-normal"><PathButton folder={folder} onShow={actions.onShow} /></TableCell>
            <TableCell className="align-top"><AccessSelect folder={folder} actions={actions} /></TableCell>
            {actions.chat ? <TableCell className="align-top"><OriginBadge folder={folder} /></TableCell> : null}
            <TableCell className="text-right align-top"><RemoveButtons folder={folder} actions={actions} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function FoldersGrid({ folders, actions }: { folders: readonly FolderRow[]; actions: RowActions }) {
  return (
    <CollectionGrid aria-label="Folders grid">
      {folders.map((folder) => (
        <CollectionCard key={folder.path} data-folder={folder.path} data-access={folder.access} onActivate={() => actions.onShow(folder)}>
          <PathButton folder={folder} onShow={actions.onShow} />
          <div className="flex flex-wrap gap-1">
            <Badge variant={folder.access === "full" ? "outline" : "secondary"} className="w-fit">{ACCESS_LABEL[folder.access]}</Badge>
            {actions.chat ? <OriginBadge folder={folder} /> : null}
          </div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
            <AccessSelect folder={folder} actions={actions} />
            <RemoveButtons folder={folder} actions={actions} />
          </div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

/** The 'Project folders' switch of a chat: on, the folders of the chat's project are reached too (`session.folders.set_project_folders`). Off, and disabled with a hint, when the chat has no project. */
function ProjectFoldersToggle({ sessionId, enabled, busy, onChange }: { sessionId: string; enabled: boolean; busy: boolean; onChange: (enabled: boolean) => void }) {
  const client = useClient();
  // the same query as the task folder chip: how a chat names its project
  const bound = useQuery({ queryKey: keys.sessions.project(sessionId), queryFn: () => client.sessions.project.get({ sessionId }), retry: false });
  const hasProject = bound.data?.project != null;
  return (
    <div
      className="flex h-(--chrome-control-height) shrink-0 items-center gap-2 text-sm whitespace-nowrap"
      data-slot="project-folders-toggle"
      title={hasProject ? "The model also reaches the folders of this chat's project" : NO_PROJECT_HINT}
    >
      <Switch size="sm" aria-label="Project folders" checked={hasProject && enabled} disabled={!hasProject || busy} onCheckedChange={onChange} />
      <span>Project folders</span>
    </div>
  );
}

type Change = { readonly folder: FolderRow; readonly scope: FolderScope } & ({ readonly access: FolderAccess } | { readonly remove: true });

/** The list of one source: the chat's (`sessionId`) or, with none, the library. Reads and changes go through the hooks of `FolderLists.ts`. */
function useFolderSource(sessionId: string | null) {
  const client = useClient();
  const queries = useQueryClient();
  const library = useWorkspaceFolders({ enabled: sessionId === null });
  const session = useSessionFolders(sessionId);
  const chatList = useSessionFolderMutations(sessionId ?? "");
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: sessionId === null ? keys.workspaceFolders : keys.sessionFolders(sessionId) });
  const change = useMutation({
    mutationFn: async (input: Change) => {
      const { path } = input.folder;
      if (sessionId === null) {
        return "remove" in input ? await client.workspace.folders.remove({ path }) : await client.workspace.folders.add({ path, access: input.access });
      }
      return "remove" in input ? await chatList.remove(path, input.scope) : await chatList.setAccess(path, input.access, input.scope);
    },
    onSettled: () => void refresh(),
  });
  const toggle = useMutation({ mutationFn: async (enabled: boolean) => await chatList.setProjectFolders(enabled) });
  return {
    query: sessionId === null ? library : session,
    rows: (sessionId === null ? library.data : session.data?.items) as readonly FolderRow[] | undefined,
    projectFoldersEnabled: session.data?.projectFoldersEnabled ?? false,
    refresh,
    change,
    toggle,
  };
}

/** One list of folders. With a `sessionId` it is that chat's list (a badge on each row, the scope in each control, the Project folders switch); with none it is the Global list. */
export function FoldersTab({ sessionId = null }: { sessionId?: string | null }) {
  const [search, setSearch] = useState("");
  const [access, setAccess] = useState<Access>("all");
  const [view, setView] = useCollectionView("folders");
  const [adding, setAdding] = useState(false);
  const detail = useDetail<FolderRow>();
  const source = useFolderSource(sessionId);
  const list = source.query;
  const unavailable = list.isError && notConfigured(list.error);
  const all = source.rows ?? [];
  const shown = all.filter((folder) => (access === "all" || folder.access === access) && matchesSearch(search, folder.path, folder.access));
  const actions: RowActions = {
    chat: sessionId !== null,
    busy: source.change.isPending,
    onShow: detail.show,
    onAccess: (folder, next, scope) => source.change.mutate({ folder, access: next, scope }),
    onRemove: (folder, scope) => source.change.mutate({ folder, remove: true, scope }),
  };
  const shownOrigin = detail.shown === null ? undefined : originOf(detail.shown);
  return (
    <section aria-label={sessionId === null ? "Folders for the model" : "Folders of this chat"}>
      <CollectionToolbar
        noun={sessionId === null ? "folders" : "chat folders"}
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        newLabel="Add folder"
        onNew={() => setAdding(true)}
        newDisabled={unavailable}
        newHint="This engine keeps no list of folders"
        onRefresh={() => void source.refresh()}
        refreshing={list.isFetching}
        filters={<FilterGroup label="Access" options={ACCESS_FILTER} value={access} onChange={setAccess} />}
        extra={sessionId === null ? undefined : <ProjectFoldersToggle sessionId={sessionId} enabled={source.projectFoldersEnabled} busy={source.toggle.isPending} onChange={(enabled) => source.toggle.mutate(enabled)} />}
      />
      {list.isError ? (
        unavailable ? (
          <ProblemAlert title="Folders are not set up" message="This engine keeps no list of folders for the file tools: start it with a data folder (--workspace-folders or AGENT_HARNESS_DATA_DIR)." />
        ) : (
          <ProblemAlert message={messageOf(list.error)} />
        )
      ) : null}
      {source.change.isError ? <ProblemAlert message={messageOf(source.change.error)} /> : null}
      {source.toggle.isError ? <ProblemAlert message={messageOf(source.toggle.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        all.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {sessionId === null ? "No folder yet. The model works only in its own folder for each session." : "No folder yet in this chat. The model works only in its own folder."} Use Add folder to give it another one.
          </p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No folder matches.</p>
        ) : (
          <ScrollPages items={shown} resetKey={`${search}|${access}`}>
            {(visible) => (view === "list" ? <FoldersTable folders={visible} actions={actions} /> : <FoldersGrid folders={visible} actions={actions} />)}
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
          ...(shownOrigin === undefined ? [] : [{ label: "List", value: ORIGIN_LABEL[shownOrigin] }]),
        ]}
      />
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{sessionId === null ? "Add a folder for the model" : "Add a folder for this chat"}</DialogTitle>
            <DialogDescription>
              {sessionId === null ? "The model can read it in every new chat, and write in it as the access says." : "The model can read it in this chat, and write in it as the access says."} Keys and credentials in it stay unreadable.
            </DialogDescription>
          </DialogHeader>
          <AddFolderForm sessionId={sessionId} onAdded={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** The chat the settings are opened from: the one the address names, else `?session=` (the settings route holds no chat of its own). Null when none. */
const useSettingsChat = (): string | null => useResolvedSession() ?? hashParam("session");

/** The Folders tab of the settings: the Global list, and below it this chat's list when a chat is open. */
export function FoldersSections() {
  const chatId = useSettingsChat();
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h3 className="mb-3 text-sm font-medium">Global</h3>
        <FoldersTab />
      </div>
      {chatId === null ? null : (
        <div>
          <h3 className="mb-3 text-sm font-medium">This chat</h3>
          <FoldersTab sessionId={chatId} />
        </div>
      )}
    </div>
  );
}
