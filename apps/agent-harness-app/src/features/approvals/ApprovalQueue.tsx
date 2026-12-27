import { useState } from "react";
import { questionAskOf } from "../chat/ComposerContextMenuAsk";
import { ComposerContextMenuQuestion } from "../chat/ComposerContextMenuQuestion";
import { ShieldQuestionIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ComposerContextMenuApproval } from "../chat/ComposerContextMenuApproval";
import { approvalCards, useAnswer, useApprovalInbox, useWaiting } from "./Approvals";

export function ApprovalQueue() {
  const inbox = useApprovalInbox();
  const waiting = useWaiting();
  const answer = useAnswer();
  const cards = approvalCards(inbox.data ?? [], waiting.data ?? []);
  const [selected, select] = useState<string | null>(null);
  const index = Math.max(0, cards.findIndex(card => card.key === selected));
  const card = cards[index];
  if (!card) return null;
  const { key, session, approvalId, ask, decision, deadline } = card;
  const label = cards.some(item => item.kind === "question") ? "Review requests" : "Review approvals";
  return (
    <Dialog>
      <DialogTrigger render={<Button className="fixed right-4 top-14 z-40 shadow-md" />}>
        <ShieldQuestionIcon /> {label} ({cards.length})
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{card.kind === "question" ? "Question" : "Needs your approval"}</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
          {cards.length > 1 && (
            <div className="flex items-center justify-between gap-2">
              <Button variant="outline" size="sm" disabled={index === 0} onClick={() => select(cards[index - 1]!.key)}>Previous</Button>
              <span>{index + 1} of {cards.length}</span>
              <Button variant="outline" size="sm" disabled={index + 1 === cards.length} onClick={() => select(cards[index + 1]!.key)}>Next</Button>
            </div>
          )}
          <section key={key} data-approval-session={session} className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Session {session.slice(0, 8)}
              {deadline ? ` - Expires ${new Date(deadline).toLocaleTimeString()}` : ""}
            </p>
            {card.kind === "question" ? (
              <ComposerContextMenuQuestion
                ask={questionAskOf({ askId: ask.askId, callId: ask.askId, turnId: decision.turnId! }, { ...ask.input, title: ask.title, description: ask.description })}
                onAnswer={async replies => { await answer.mutateAsync({ ...decision, replies }); }}
              />
            ) : (
              <ComposerContextMenuApproval
                ask={ask}
                approvalId={approvalId}
                onAnswer={async (approved, duration) => {
                  await answer.mutateAsync({ ...decision, approved, duration });
                }}
              />
            )}
          </section>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
