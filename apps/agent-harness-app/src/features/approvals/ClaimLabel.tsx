import { useLocalization } from "@agent-harness/i18n/react";

import { useWhoami } from "../sidebar/Whoami";
import { ClaimKind, claimState, useApprovalInbox } from "./Approvals";

const NAME_MAX = 12;

/** A small advisory label on a pending ask someone holds ("Claimed by <name>"); nothing for an unclaimed ask. The answer buttons stay enabled. */
export function ClaimLabel({ askId }: { readonly askId: string }) {
  const { engine } = useLocalization();
  const me = useWhoami();
  const inbox = useApprovalInbox();
  const item = inbox.data?.find((one) => one.askId === askId);
  const state = claimState(item?.claimedBy, me);
  switch (state.kind) {
    case ClaimKind.Unclaimed:
      return null;
    case ClaimKind.ClaimedByMe:
      return <span data-claim="me" className="text-xs opacity-70">{engine.t("app.approvals.claimedByMe")}</span>;
    case ClaimKind.ClaimedByOther:
      return <span data-claim="other" className="text-xs opacity-70">{engine.t("app.approvals.claimedBy", { name: state.by.slice(0, NAME_MAX) })}</span>;
  }
}
