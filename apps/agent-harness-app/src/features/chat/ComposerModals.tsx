import { Suspense, lazy } from "react";
import type { ComponentType, LazyExoticComponent } from "react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { useSidebarProject } from "../sidebar/CurrentProject";
import { modalText, type ModalTexts } from "./ModalText";

// What a press in the composer opens: a modal over the chat, not the settings page (the person keeps the message they were writing and the place in the
// session). One registry, so a new one is a row here: the kind a caller names, the title and the line under it, and the content, a lazy chunk (the
// collection pages are the ones the settings use, so a modal and its settings page show the same list). The popup state of the composer holds the
// open kind (`PopupKind.Modal`), so one modal shows at a time and `/tools` while another is open replaces it.

export const ComposerModalKind = { Folders: "folders", Skills: "skills", Mcp: "mcp", Tools: "tools", Plugins: "plugins" } as const;
export type ComposerModalKind = (typeof ComposerModalKind)[keyof typeof ComposerModalKind];

/** What a modal's content may be told by whoever opened it. */
export type ComposerModalContentProps = { readonly adding?: boolean; readonly onClose: () => void };

/** What the content gets: what its opener told it, and the project the modal is in (null in a chat), for a modal whose list follows the scope. */
export type ScopedModalContentProps = ComposerModalContentProps & { readonly projectId: string | null; readonly sessionId: string | null };

type Entry = ModalTexts & {
  readonly Content: LazyExoticComponent<ComponentType<ScopedModalContentProps>>;
};

export const COMPOSER_MODALS: Readonly<Record<ComposerModalKind, Entry>> = {
  folders: {
    title: "Folders for this chat",
    about: "The model can reach these folders in this chat only. A new chat starts with a copy of the Global list.",
    adding: { title: "Add a folder for this chat", about: "The model can read it in this chat, and write in it as the access says. Keys and credentials in it stay unreadable." },
    project: {
      title: "Folders for this project",
      about: "Besides its own folder, the model can reach these, only in this project.",
      adding: { title: "Add a folder for this project", about: "The model can read it in this project, and a write there asks first. Keys and credentials in it stay unreadable." },
    },
    // opened by "Add folder…" it is the add form alone (one modal, not the list with a second one over it); a chat has the chat list, a project its own folders
    Content: lazy(() =>
      Promise.all([import("../settings/FoldersTab"), import("../settings/ProjectFoldersTab")]).then(([chat, project]) => ({
        default: ({ adding, onClose, projectId, sessionId }: ScopedModalContentProps) =>
          projectId === null ? (adding === true ? <chat.AddFolderForm sessionId={sessionId} onAdded={onClose} /> : <chat.FoldersTab sessionId={sessionId} />) : adding === true ? <project.AddProjectFolderForm projectId={projectId} onAdded={onClose} /> : <project.ProjectFoldersTab projectId={projectId} />,
      })),
    ),
  },
  skills: {
    title: "Skills",
    about: "The skills the model can use.",
    Content: lazy(() => import("../../screens/settings/SkillsTab").then((module) => ({ default: () => <module.SkillsTab /> }))),
  },
  mcp: {
    title: "MCP servers",
    about: "The MCP servers whose tools the model can call.",
    Content: lazy(() => import("../settings/McpServers").then((module) => ({ default: () => <module.McpServers /> }))),
  },
  tools: {
    title: "Tools",
    about: "The tools the model can call.",
    Content: lazy(() => import("../settings/ToolsTab").then((module) => ({ default: () => <module.ToolsTab /> }))),
  },
  plugins: {
    title: "Plugins",
    about: "Core plugins ship with the host. Community plugins do not.",
    Content: lazy(() => import("../settings/ExtensionsTab").then((module) => ({ default: () => <module.PluginManagerModal /> }))),
  },
};

export type ComposerModalProps = ComposerModalContentProps & { readonly kind: ComposerModalKind; /** The chat the composer is in; null in a draft, which has no list of its own yet (the dialog then shows the Global list the chat will copy). */ readonly sessionId: string | null };

export function ComposerModal({ kind, adding, sessionId, onClose }: ComposerModalProps) {
  const projectId = useSidebarProject();
  const entry = COMPOSER_MODALS[kind];
  const { Content } = entry;
  const { title, about } = modalText(entry, projectId, adding === true);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className={`flex max-h-[85vh] flex-col ${adding === true && entry.adding !== undefined ? "sm:max-w-lg" : "sm:max-w-3xl"}`} data-composer-modal={kind}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <div className={kind === ComposerModalKind.Plugins ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "min-h-0 flex-1 overflow-auto"}>
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading</p>}>
            <Content onClose={onClose} projectId={projectId} sessionId={sessionId} {...(adding === undefined ? {} : { adding })} />
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}
