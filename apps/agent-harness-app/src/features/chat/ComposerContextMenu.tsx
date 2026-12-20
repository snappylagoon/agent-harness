import type { ReactNode } from "react";
import { CouncilProgress } from "../council/CouncilRun";

import { Slot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { SessionSlotContext } from "../../slots/Slots";
import type { AnswerDuration } from "../approvals/Approvals";
import { AskKind } from "./ComposerContextMenuAsk";
import type { OpenAsk, Reply } from "./ComposerContextMenuAsk";
import { ComposerContextMenuApproval } from "./ComposerContextMenuApproval";
import { ComposerContextMenuQuestion } from "./ComposerContextMenuQuestion";
import { MenuKind, heldOfMenu, showsPicker } from "./ComposerContextMenuState";
import type { MenuState } from "./ComposerContextMenuState";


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
  readonly council?: ReactNode;
  readonly ctx: SessionSlotContext;
};

export function ComposerContextMenu({ menu, ask, onAnswer, onFolderChosen, picker, queue, council, ctx }: ComposerContextMenuProps) {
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
  return (
    <div data-slot="chat-composer-context-menu" data-menu={menu.kind} className="mb-2 flex flex-col gap-2 empty:hidden">
      {holds ? <div hidden={menu.kind === MenuKind.Picker}>{card()}</div> : null}
      {queue == null ? null : <div hidden={showsPicker(menu)}>{queue}</div>}
      {showsPicker(menu) ? picker : null}
      {holds || showsPicker(menu) ? null : council}
      <CouncilProgress sessionId={ctx.sessionId} />
      <Slot slot={UiSlot.ChatComposerContextMenu} ctx={ctx} />
    </div>
  );
}
