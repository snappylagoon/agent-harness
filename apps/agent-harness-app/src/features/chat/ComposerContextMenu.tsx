import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { WhilePaneVisible } from "../layout/PaneGeometry";
import { SlotEntry, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { ComposerMenuSlotContext, ComposerPanel, Contribution } from "../../slots/Slots";
import type { AnswerDuration } from "../approvals/Approvals";
import { AskKind } from "./ComposerContextMenuAsk";
import type { OpenAsk, Reply } from "./ComposerContextMenuAsk";
import { ComposerContextMenuApproval } from "./ComposerContextMenuApproval";
import { ComposerContextMenuQuestion } from "./ComposerContextMenuQuestion";
import { MenuKind, heldOfMenu, showsPicker } from "./ComposerContextMenuState";
import type { MenuState } from "./ComposerContextMenuState";
import { ComposerContextMenuPanel } from "./ComposerContextMenuPanel";


export type AskAnswer =
  | { readonly kind: typeof AskKind.Approval; readonly approved: boolean; readonly duration: AnswerDuration }
  | { readonly kind: typeof AskKind.Question; readonly replies: readonly Reply[] };

export type ComposerContextMenuProps = {
  readonly menu: MenuState;
  readonly ask: OpenAsk | null;
  readonly onAnswer?: (ask: OpenAsk, answer: AskAnswer) => Promise<void>;
  readonly onFolderChosen?: (path: string) => Promise<void>;
  readonly picker: ReactNode;
  readonly queue?: ReactNode;
  readonly notices?: ReactNode;
  readonly anchor: HTMLElement | null;
  readonly panel?: ComposerPanel;
  readonly readOnly: boolean;
  readonly ctx: ComposerMenuSlotContext;
};

export function ComposerContextMenu({ menu, ask, onAnswer, onFolderChosen, picker, queue, notices, anchor, panel, readOnly, ctx }: ComposerContextMenuProps) {
  const entries = useSlot(UiSlot.ChatComposerContextMenu, ctx);
  const modules = entries.filter((entry) => entry.panel !== undefined);
  const [selected, select] = useState<Contribution<typeof UiSlot.ChatComposerContextMenu> | null>(null);
  const active = selected !== null && modules.includes(selected) ? selected : undefined;
  const [context, setContext] = useState<HTMLDivElement | null>(null);
  // Hiding the chat detaches refs. Keeping the node keeps the queue panel, and its state, mounted.
  const holdContext = useCallback((node: HTMLDivElement | null) => { if (node !== null) setContext(node); }, []);
  const held = heldOfMenu(menu);
  const holds = held !== null && ask !== null && ask.askId === held.askId;
  const card = (): ReactNode => {
    if (!holds || onAnswer === undefined) {
      return null;
    }
    return ask.kind === AskKind.Approval ? (
      <ComposerContextMenuApproval key={ask.askId} ask={ask} onAnswer={(approved, duration) => onAnswer(ask, { kind: AskKind.Approval, approved, duration })} />
    ) : (
      <ComposerContextMenuQuestion key={ask.askId} ask={ask} {...(onFolderChosen === undefined || ask.linkChosenFolder === false ? {} : { onFolderChosen })} onAnswer={(replies) => onAnswer(ask, { kind: AskKind.Question, replies })} />
    );
  };
  const available = !holds && !showsPicker(menu);
  const renderPanel = ({ label, content }: ComposerPanel) => available ? (
    <ComposerContextMenuPanel anchor={anchor} label={label}>{content}</ComposerContextMenuPanel>
  ) : null;
  const entryCtx = panel === undefined && active === undefined ? { ...ctx, renderPanel } : ctx;
  const notes = ctx.sessionId === undefined ? [] : entries.filter((entry) => entry.panel === undefined);
  const modulePanel = !readOnly && panel === undefined && active !== undefined ? renderPanel({
    label: active.label ?? active.id,
    content: <div className="space-y-2 p-3" onSubmit={(event) => event.stopPropagation()} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) select(null);
    }}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium">{active.label ?? active.id}</h2>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close plugin panel" onClick={() => select(null)}><XIcon aria-hidden /></Button>
      </div>
      <SlotEntry key={active.id} entry={active} ctx={ctx} position={{ index: modules.indexOf(active), count: modules.length }} />
    </div>,
  }) : null;
  // The one visibility rule of the menu: everything below, portaled or not, shows and acts only while its own chat is on screen.
  return (
    <WhilePaneVisible>
    <div className="relative">
      {queue != null && !showsPicker(menu) && panel === undefined && modulePanel === null && context !== null ? (
        <ComposerContextMenuPanel anchor={context} label="Message queue" bounded>
          {queue}
        </ComposerContextMenuPanel>
      ) : null}
      {showsPicker(menu) ? picker : null}
      {panel === undefined ? null : renderPanel(panel)}
      {modulePanel}
      <div ref={holdContext} data-slot="chat-composer-context-menu" data-menu={menu.kind} className="absolute inset-x-0 bottom-full z-20 mb-2 flex max-h-[50dvh] flex-col gap-2 overflow-y-auto rounded-(--composer-radius) bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10 [&:not(:has(>:not([hidden])))]:invisible [&:not(:has(>:not([hidden])))]:p-0">
      {holds ? <div hidden={menu.kind === MenuKind.Picker}>{card()}</div> : null}
      {notices}
      {modules.length === 0 ? null : <div className="flex flex-wrap gap-1">
        {modules.map((entry) => <Button key={entry.id} type="button" size="sm" variant="outline" aria-haspopup="dialog"
          aria-expanded={modulePanel !== null && active?.id === entry.id} disabled={readOnly || !available || panel !== undefined}
          onClick={() => select((current) => current === entry ? null : entry)}>{entry.label ?? entry.id}</Button>)}
      </div>}
      {notes.map((entry, index) => <SlotEntry key={entry.id} entry={entry} ctx={entryCtx} position={{ index, count: notes.length }} />)}
      </div>
    </div>
    </WhilePaneVisible>
  );
}
