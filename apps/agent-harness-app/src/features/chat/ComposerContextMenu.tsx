import type { ReactNode } from "react";

import { Slot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { ComposerPanel, SessionSlotContext } from "../../slots/Slots";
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
  readonly anchor: HTMLElement | null;
  readonly panel?: ComposerPanel;
  readonly ctx?: SessionSlotContext;
};

export function ComposerContextMenu({ menu, ask, onAnswer, onFolderChosen, picker, queue, anchor, panel, ctx }: ComposerContextMenuProps) {
  const held = heldOfMenu(menu);
  const holds = held !== null && ask !== null && ask.askId === held.askId;
  const card = (): ReactNode => {
    if (!holds || onAnswer === undefined) {
      return null;
    }
    return ask.kind === AskKind.Approval ? (
      <ComposerContextMenuApproval key={ask.askId} ask={ask} onAnswer={(approved, duration) => onAnswer(ask, { kind: AskKind.Approval, approved, duration })} />
    ) : (
      <ComposerContextMenuQuestion key={ask.askId} ask={ask} {...(onFolderChosen === undefined ? {} : { onFolderChosen })} onAnswer={(replies) => onAnswer(ask, { kind: AskKind.Question, replies })} />
    );
  };
  const renderPanel = ({ label, content }: ComposerPanel) => holds || showsPicker(menu) ? null : (
    <ComposerContextMenuPanel anchor={anchor} label={label}>{content}</ComposerContextMenuPanel>
  );
  return (
    <div data-slot="chat-composer-context-menu" data-menu={menu.kind} className="mb-2 flex flex-col gap-2 empty:hidden">
      {holds ? <div hidden={menu.kind === MenuKind.Picker}>{card()}</div> : null}
      {queue == null ? null : <div hidden={showsPicker(menu)}>{queue}</div>}
      {showsPicker(menu) ? picker : null}
      {panel === undefined ? null : renderPanel(panel)}
      {ctx === undefined ? null : <Slot slot={UiSlot.ChatComposerContextMenu} ctx={panel === undefined ? { ...ctx, renderPanel } : ctx} />}
    </div>
  );
}
