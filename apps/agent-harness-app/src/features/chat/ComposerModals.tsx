import { Suspense, lazy } from "react";
import type { ComponentType, LazyExoticComponent } from "react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

// What a press in the composer opens: a modal over the chat, not the settings page (the person keeps the message they were writing and the place in the
// session). One registry, so a new one is a row here: the kind a caller names, the title and the line under it, and the content, a lazy chunk (the
// collection pages are the ones the settings use, so a modal and its settings page show the same list). The popup state of the composer holds the
// open kind (`PopupKind.Modal`), so one modal shows at a time and `/tools` while another is open replaces it.

export const ComposerModalKind = { Folders: "folders", Skills: "skills", Mcp: "mcp", Tools: "tools", Plugins: "plugins" } as const;
export type ComposerModalKind = (typeof ComposerModalKind)[keyof typeof ComposerModalKind];

/** What a modal's content may be told by whoever opened it. */
export type ComposerModalContentProps = { readonly adding?: boolean; readonly onClose: () => void };

type Entry = {
  readonly title: string;
  readonly about: string;
  /** The title and line when it is opened to add (a form alone, not the list). */
  readonly adding?: { readonly title: string; readonly about: string };
  readonly Content: LazyExoticComponent<ComponentType<ComposerModalContentProps>>;
};

export const COMPOSER_MODALS: Readonly<Record<ComposerModalKind, Entry>> = {
  folders: {
    title: "Folders for the model",
    about: "Besides its own folder in each session, the model's file tools can reach these, in every session.",
    adding: { title: "Add a folder for the model", about: "The model can read it in every session, and write in it as the access says. Keys and credentials in it stay unreadable." },
    // opened by "Add folder…" it is the add form alone (one modal, not the list with a second one over it)
    Content: lazy(() => import("../settings/FoldersTab").then((module) => ({ default: ({ adding, onClose }: ComposerModalContentProps) => (adding === true ? <module.AddFolderForm onAdded={onClose} /> : <module.FoldersTab />) }))),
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
    about: "The plugins the host mounted and what each registers.",
    Content: lazy(() => import("../settings/PluginsTab").then((module) => ({ default: () => <module.PluginsTab /> }))),
  },
};

export type ComposerModalProps = ComposerModalContentProps & { readonly kind: ComposerModalKind };

export function ComposerModal({ kind, adding, onClose }: ComposerModalProps) {
  const entry = COMPOSER_MODALS[kind];
  const { Content } = entry;
  const { title, about } = adding === true && entry.adding !== undefined ? entry.adding : entry;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className={`flex max-h-[85vh] flex-col ${adding === true && entry.adding !== undefined ? "sm:max-w-lg" : "sm:max-w-3xl"}`} data-composer-modal={kind}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto">
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading</p>}>
            <Content onClose={onClose} {...(adding === undefined ? {} : { adding })} />
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}
