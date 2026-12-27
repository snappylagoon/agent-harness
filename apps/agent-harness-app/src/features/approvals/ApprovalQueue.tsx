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
  if (cards.length === 0) return null;
  return (
    <Dialog>
      <DialogTrigger render={<Button className="fixed right-4 top-14 z-40 shadow-md" />}>
        <ShieldQuestionIcon /> Review approvals ({cards.length})
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Needs your approval</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
          {cards.map(({ key, session, approvalId, ask, decision, deadline }) => (
            <section key={key} data-approval-session={session} className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Session {session.slice(0, 8)}
                {deadline ? ` - Expires ${new Date(deadline).toLocaleTimeString()}` : ""}
              </p>
              <ComposerContextMenuApproval
                ask={ask}
                approvalId={approvalId}
                onAnswer={async (approved, duration) => {
                  await answer.mutateAsync({ ...decision, approved, duration });
                }}
              />
            </section>
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
