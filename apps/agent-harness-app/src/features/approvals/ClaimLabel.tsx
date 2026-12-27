import { useLocalization } from "@agent-harness/i18n/react";

import { useWhoami } from "../sidebar/Whoami";
import { ClaimKind, claimState, useApprovalInbox } from "./Approvals";

const NAME_MAX = 12;

export function ClaimLabel({ askId, approvalId }: { readonly askId: string; readonly approvalId?: string }) {
  const { engine } = useLocalization();
  const me = useWhoami();
  const inbox = useApprovalInbox();
  const item = inbox.data?.find((one) => approvalId === undefined ? one.askId === askId : one.id === approvalId);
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
