import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpenIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";
import { FolderOrigin, FolderScope } from "@agent-harness/core/SessionFolders";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsAction, SettingsTable } from "@/features/settings/SettingsTable";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hashParam } from "../../lib/Hash";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { PermissionChoice, folderAccessFor } from "../chat/PermissionMode";
import { pendingPermission } from "../chat/PendingPermission";
import { ACCESS_LABEL, ACCESS_LEGEND, ORIGIN_LABEL, type FolderAccess, type GivenFolder, type SessionFolder } from "./Folders";
import { useSessionFolderMutations, useSessionFolders, useWorkspaceFolders } from "./FolderLists";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { useFocusedWorkspaceSession } from "../navigation/WorkspaceNavigation";


type Show = (folder: FolderRow) => void;

type FolderRow = GivenFolder | SessionFolder;
const originOf = (folder: FolderRow): FolderOrigin | undefined => ("origin" in folder ? folder.origin : undefined);

type Access = "all" | FolderAccess;
const ACCESS_FILTER: readonly { readonly value: Access; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "ask", label: "Ask" },
  { value: "full", label: "Full" },
];

const NO_PROJECT_HINT = "This chat has no project";
const ACCESS_CHOICES = (["ask", "full"] as const).map((value) => ({ value, label: ACCESS_LABEL[value] }));

const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

type RowActions = {
  readonly chat: boolean;
  readonly busy: boolean;
  readonly onShow: Show;
  readonly onAccess: (folder: FolderRow, access: FolderAccess, scope: FolderScope) => void;
  readonly onRemove: (folder: FolderRow, scope: FolderScope) => void;
};

function AccessSelect({ folder, actions }: { folder: FolderRow; actions: RowActions }) {
  const inGlobal = actions.chat && originOf(folder) === FolderOrigin.Global;
  return (
    <div className="flex flex-wrap gap-1">
      <ChoiceSelect
        size="sm"
        aria-label={actions.chat ? `Access of ${folder.path} in this chat` : `Access of ${folder.path}`}
        title={actions.chat ? "Access in this chat" : undefined}
        value={folder.access}
        disabled={actions.busy}
        options={ACCESS_CHOICES}
        onChange={(access) => actions.onAccess(folder, access, FolderScope.Chat)}
      />
      {inGlobal ? (
        <ChoiceSelect size="sm" aria-label={`Access of ${folder.path} in Global`} title="Access in the Global list" value={null} placeholder="Set in Global…" disabled={actions.busy} options={ACCESS_CHOICES} onChange={(access) => actions.onAccess(folder, access, FolderScope.Global)} />
      ) : null}
    </div>
  );
}

function RemoveButtons({ folder, actions }: { folder: FolderRow; actions: RowActions }) {
  const inGlobal = actions.chat && originOf(folder) === FolderOrigin.Global;
  return (
    <div className="flex flex-wrap justify-end gap-1">
      <SettingsAction icon={Trash2Icon} label={inGlobal ? "Remove from this chat" : "Remove"} variant="outline" aria-label={inGlobal ? `Remove ${folder.path} from this chat` : `Remove ${folder.path}`} disabled={actions.busy} onClick={() => actions.onRemove(folder, FolderScope.Chat)} />
      {inGlobal ? (
        <SettingsAction icon={Trash2Icon} label="Remove from Global" variant="ghost" aria-label={`Remove ${folder.path} from Global`} title="Remove from Global. Chats keep their copies." disabled={actions.busy} onClick={() => actions.onRemove(folder, FolderScope.Global)} />
      ) : null}
    </div>
  );
}

function OriginBadge({ folder }: { folder: FolderRow }) {
  const origin = originOf(folder);
  return origin === undefined ? null : (
    <Badge variant={origin === FolderOrigin.Global ? "secondary" : "outline"} className="w-fit" data-origin={origin}>
      {ORIGIN_LABEL[origin]}
    </Badge>
  );
}

const SCOPE_OPTIONS: readonly { readonly value: FolderScope; readonly label: string }[] = [
  { value: FolderScope.Chat, label: "This chat only" },
  { value: FolderScope.Global, label: "Global (every new chat, and this chat)" },
];

export function AddFolderForm({ onAdded, sessionId = null }: { onAdded: () => void; sessionId?: string | null }) {
  const client = useClient();
  const queries = useQueryClient();
  const chatList = useSessionFolderMutations(sessionId ?? "");
  const [path, setPath] = useState("");
  const [access, setAccess] = useState<FolderAccess>(() => folderAccessFor(pendingPermission() ?? PermissionChoice.Ask));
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
      data-dialog-form=""
      aria-label="Add a folder"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim() !== "") {
          add.mutate();
        }
      }}
    >
      <DialogBody>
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
            <ChoiceSelect id="folder-access" value={access} options={ACCESS_CHOICES} onChange={setAccess} />
            <FieldDescription>{ACCESS_LEGEND[access]}</FieldDescription>
          </Field>
          {sessionId === null ? null : (
            <Field>
              <FieldLabel htmlFor="folder-scope">Where to add it</FieldLabel>
              <ChoiceSelect id="folder-scope" value={scope} options={SCOPE_OPTIONS} onChange={setScope} />
              <FieldDescription>{scope === FolderScope.Chat ? "Only this chat reaches it. A new chat does not get it." : "It joins the Global list, which every new chat starts with, and this chat's list."}</FieldDescription>
            </Field>
          )}
        </FieldGroup>
        {add.isError ? <div className="mt-3"><ProblemAlert message={messageOf(add.error)} /></div> : null}
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={add.isPending || path.trim() === ""}>
          {add.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Add folder
        </Button>
      </DialogFooter>
    </form>
  );
}

function PathButton({ folder, onShow }: { folder: FolderRow; onShow: Show }) {
  return (
    <button type="button" className="text-left font-mono text-xs font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(folder)}>
      {folder.path}
    </button>
  );
}

function FoldersTable({ folders, actions }: { folders: readonly FolderRow[]; actions: RowActions }) {
  return (
    <SettingsTable aria-label="Folders list" columns={actions.chat ? ["auto", "14rem", "6rem", "5rem"] : ["auto", "12rem", "5rem"]} actions minWidth={actions.chat ? 38 : 32}>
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
    </SettingsTable>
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

function ProjectFoldersToggle({ sessionId, enabled, busy, onChange }: { sessionId: string; enabled: boolean; busy: boolean; onChange: (enabled: boolean) => void }) {
  const client = useClient();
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
        <DialogContent scrollable className="sm:max-w-lg">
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

const useSettingsChat = (): string | null => useFocusedWorkspaceSession() ?? hashParam("session");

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
