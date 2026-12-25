import { useLocalization } from "@agent-harness/i18n/react";
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardPasteIcon, CopyIcon, ScissorsIcon, TextSelectIcon, Undo2Icon, WandSparklesIcon } from "lucide-react";
import type { Dispatch } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Kbd, KbdGroup } from "@/components/ui/kbd";

import { keys } from "../../client/Query";
import { PromptIcon, SkillIcon } from "../kinds/KindIcons";
import { NEW_PROMPT } from "../settings/PromptCommands";
import { PromptEditorDialog } from "../settings/PromptEditorDialog";
import { SkillCreateDialog } from "../settings/SkillCreateDialog";
import { NEW_SKILL } from "../settings/Skills";
import { virtualAnchor } from "../sidebar/RowContextMenu";
import { SelectionCreateTarget, SelectionMenuEventType, SelectionMenuKind, selectionMenuAvailability } from "./ComposerSelectionMenuState";
import type { SelectionMenuEvent, SelectionMenuState, SelectionRange } from "./ComposerSelectionMenuState";


export type ComposerSelectionMenuProps = {
  readonly state: SelectionMenuState;
  readonly dispatch: Dispatch<SelectionMenuEvent>;
  readonly draft: string;
  readonly readOnly: boolean;
  readonly takenSkills: readonly string[];
  readonly onUndo: () => void;
  readonly onCut: (selection: SelectionRange) => void;
  readonly onCopy: (selection: SelectionRange) => void;
  readonly onPaste: (selection: SelectionRange) => void;
  readonly onSelectAll: () => void;
};

export function ComposerSelectionMenu({ state, dispatch, draft, readOnly, takenSkills, onUndo, onCut, onCopy, onPaste, onSelectAll }: ComposerSelectionMenuProps) {
  const { engine } = useLocalization();
  const queries = useQueryClient();

  const open = state.kind === SelectionMenuKind.MenuOpen ? state : null;
  const availability = open === null ? null : selectionMenuAvailability(open.selection, draft, readOnly);

  const closePromptDialog = (): void => dispatch({ type: SelectionMenuEventType.DialogClosed, kind: SelectionMenuKind.CreatingPrompt });
  const closeSkillDialog = (): void => dispatch({ type: SelectionMenuEventType.DialogClosed, kind: SelectionMenuKind.CreatingSkill });

  return (
    <>
      <DropdownMenu open={open !== null} onOpenChange={(next) => (next ? undefined : dispatch({ type: SelectionMenuEventType.MenuClosed }))}>
        {open === null || availability === null ? null : (
          <DropdownMenuContent aria-label={engine.t("app.composer.editorMenu")} anchor={virtualAnchor(open.point)} side="bottom" align="start" sideOffset={0} className="w-56">
            <DropdownMenuItem disabled={!availability.canUndo} onClick={onUndo}>
              <Undo2Icon aria-hidden="true" />
              {engine.t("app.composer.undo")}
              <DropdownMenuShortcut><KbdGroup><Kbd>Ctrl</Kbd><Kbd>Z</Kbd></KbdGroup></DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!availability.canCut} onClick={() => onCut(open.selection)}>
              <ScissorsIcon aria-hidden="true" />
              {engine.t("app.composer.cut")}
              <DropdownMenuShortcut><KbdGroup><Kbd>Ctrl</Kbd><Kbd>X</Kbd></KbdGroup></DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!availability.canCopy} onClick={() => onCopy(open.selection)}>
              <CopyIcon aria-hidden="true" />
              {engine.t("app.composer.copy")}
              <DropdownMenuShortcut><KbdGroup><Kbd>Ctrl</Kbd><Kbd>C</Kbd></KbdGroup></DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!availability.canPaste} onClick={() => onPaste(open.selection)}>
              <ClipboardPasteIcon aria-hidden="true" />
              {engine.t("app.composer.paste")}
              <DropdownMenuShortcut><KbdGroup><Kbd>Ctrl</Kbd><Kbd>V</Kbd></KbdGroup></DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!availability.canSelectAll} onClick={onSelectAll}>
              <TextSelectIcon aria-hidden="true" />
              {engine.t("app.composer.selectAll")}
              <DropdownMenuShortcut><KbdGroup><Kbd>Ctrl</Kbd><Kbd>A</Kbd></KbdGroup></DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                {...(availability.canCreateFromSelection
                  ? {}
                  : { disabled: true, title: engine.t("app.composer.createFromSelectionHint"), className: "data-disabled:pointer-events-none data-disabled:opacity-50" })}
              >
                <WandSparklesIcon aria-hidden="true" />
                {engine.t("app.composer.createFromSelection")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44">
                <DropdownMenuItem onClick={() => dispatch({ type: SelectionMenuEventType.CreateChosen, target: SelectionCreateTarget.Prompt })}>
                  <PromptIcon aria-hidden="true" />
                  {engine.t("app.composer.createPrompt")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => dispatch({ type: SelectionMenuEventType.CreateChosen, target: SelectionCreateTarget.Skill })}>
                  <SkillIcon aria-hidden="true" />
                  {engine.t("app.composer.createSkill")}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      {state.kind === SelectionMenuKind.CreatingPrompt ? (
        <PromptEditorDialog
          row={null}
          view={false}
          start={{ ...NEW_PROMPT, body: state.initialBody }}
          startText={null}
          onDuplicate={() => undefined}
          onClose={closePromptDialog}
          onSaved={() => {
            closePromptDialog();
            void queries.invalidateQueries({ queryKey: keys.userPrompts.all });
            void queries.invalidateQueries({ queryKey: ["commands"] });
          }}
        />
      ) : null}
      {state.kind === SelectionMenuKind.CreatingSkill ? (
        <SkillCreateDialog
          start={{ ...NEW_SKILL, body: state.initialBody }}
          taken={takenSkills}
          onClose={closeSkillDialog}
          onSaved={() => {
            closeSkillDialog();
            void queries.invalidateQueries({ queryKey: keys.commands.skills });
            void queries.invalidateQueries({ queryKey: ["commands"] });
          }}
        />
      ) : null}
    </>
  );
}
