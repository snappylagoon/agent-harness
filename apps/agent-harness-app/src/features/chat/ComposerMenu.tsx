import { useLocalization } from "@agent-harness/i18n/react";
import { EyeIcon, FolderPlusIcon, PaperclipIcon, PlusIcon } from "lucide-react";
import { CommandIcon, SkillIcon } from "../kinds/KindIcons";
import { Suspense, lazy } from "react";
import type { Dispatch, ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { useSessionFiles } from "../attachments/useSessionFiles";
import { Tip } from "../sidebar/Tip";
import { inspect } from "../inspect/Inspect";
import type { PlusSub } from "./ClientActions";
import type { PickerRow } from "./PickerEntries";
import { PlusEventType, PlusKind } from "./PlusMenuState";
import type { PlusEvent, PlusState } from "./PlusMenuState";

// The "+" menu at the left of the composer: Attachments (attach files, view them), Skills and Commands, then Add folder (give the agent's file tools another folder) (searchable lists, loaded when the submenu
// opens). The tool and plugin catalogues are tabs of the settings, not part of this menu. Its open state is the composer's (`PlusState`), so `/skills`
// can open it on the submenu it means. The lists are a lazy chunk. A submenu is a group holding a list (a search box cannot be a child of a menu), so Skills and Commands are cmdk lists.

const SkillsList = lazy(() => import("./PlusLists").then((module) => ({ default: module.SkillsList })));
const CommandsList = lazy(() => import("./PlusLists").then((module) => ({ default: module.CommandsList })));

export type ComposerMenuProps = {
  /** Null on the new-session landing: no session yet, so no attachments to view. */
  readonly sessionId: string | null;
  readonly onAttachFiles: () => void;
  /** Open the chat header's attachments dialog. */
  readonly onViewAttachments?: () => void;
  /** "Add folder…": the composer opens the Folders modal with its add form. */
  readonly onAddFolder: () => void;
  readonly plus: PlusState;
  readonly onPlus: Dispatch<PlusEvent>;
  /** A row of the Skills or Commands list was chosen. */
  readonly onChoose: (row: PickerRow) => void;
};

function ViewAttachments({ sessionId, onOpen }: { sessionId: string; onOpen: () => void }) {
  const { engine } = useLocalization();
  const { files } = useSessionFiles(sessionId);
  return (
    <DropdownMenuItem onClick={onOpen}>
      <EyeIcon />
      {files.length === 0 ? engine.t("app.composer.viewAttachments") : engine.t("app.composer.viewAttachmentsCount", { count: files.length })}
    </DropdownMenuItem>
  );
}

type SubProps = { readonly sub: PlusSub; readonly label: string; readonly icon: ReactNode; readonly hint?: ReactNode; readonly plus: PlusState; readonly onPlus: Dispatch<PlusEvent>; readonly children: ReactNode };

function Sub({ sub, label, icon, hint, plus, onPlus, children }: SubProps) {
  const { engine } = useLocalization();
  const open = plus.kind === PlusKind.Open && plus.sub === sub;
  return (
    <DropdownMenuSub open={open} onOpenChange={(next) => onPlus(next ? { type: PlusEventType.SubOpened, sub } : { type: PlusEventType.SubClosed, sub })}>
      <DropdownMenuSubTrigger>
        {icon}
        {/* the label takes the free space, so the key hint sits at the right, next to the chevron */}
        <span className="flex-1">{label}</span>
        {hint === undefined ? null : <DropdownMenuShortcut className="ml-0 flex items-center gap-1">{hint}</DropdownMenuShortcut>}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-80 max-w-[calc(100vw-2rem)]" aria-label={label} role="group">
        <Suspense fallback={<div className="px-2 py-2 text-sm text-muted-foreground">{engine.t("app.composer.loading")}</div>}>{children}</Suspense>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function ComposerMenu({ sessionId, onAttachFiles, onViewAttachments, onAddFolder, plus, onPlus, onChoose }: ComposerMenuProps) {
  const { engine } = useLocalization();
  return (
    <DropdownMenu open={plus.kind === PlusKind.Open} onOpenChange={(open) => onPlus(open ? { type: PlusEventType.Opened, sub: null } : { type: PlusEventType.Closed })}>
      <Tip label={engine.t("app.composer.add")}>
        <DropdownMenuTrigger render={<InputGroupButton aria-label={engine.t("app.composer.add")} size="icon-xs" />}>
          <PlusIcon />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <PaperclipIcon />
            {engine.t("app.composer.attachments")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56">
            <DropdownMenuItem onClick={onAttachFiles}>
              <PaperclipIcon />
              {engine.t("app.composer.attachFiles")}
            </DropdownMenuItem>
            {sessionId === null || onViewAttachments === undefined ? null : <ViewAttachments sessionId={sessionId} onOpen={onViewAttachments} />}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <Sub
          sub="skills"
          label={engine.t("app.composer.skills")}
          icon={<SkillIcon />}
          plus={plus}
          onPlus={onPlus}
          hint={
            <>
              <Kbd>$</Kbd>
              <KbdGroup>
                <Kbd>Ctrl</Kbd>
                <Kbd>Shift</Kbd>
                <Kbd>K</Kbd>
              </KbdGroup>
            </>
          }
        >
          <SkillsList
            onChoose={onChoose}
            onInspect={(name) => {
              // the menu is done: the dialog opens over the chat
              onPlus({ type: PlusEventType.Closed });
              inspect({ kind: "skill", name });
            }}
          />
        </Sub>
        <Sub sub="commands" label={engine.t("app.composer.commands")} icon={<CommandIcon />} hint={<Kbd>/</Kbd>} plus={plus} onPlus={onPlus}>
          <CommandsList sessionId={sessionId} onChoose={onChoose} />
        </Sub>
        <DropdownMenuItem onClick={onAddFolder}>
          <FolderPlusIcon />
          {engine.t("app.composer.addFolder")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
