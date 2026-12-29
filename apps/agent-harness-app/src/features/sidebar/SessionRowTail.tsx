import { useDisplayFormat } from "../localization/DisplayFormat";
import { CheckoutSummary, type Checkout } from "../workspaces/ProjectCheckouts";

const ROW_BRANCH_TONE = "text-muted-foreground transition-colors group-hover/session-row:text-primary";

export function SessionRowCheckout({ checkout, onHistory, branchLocked = false, className = "flex min-w-0 [&_button]:relative [&_button]:z-10" }: {
  readonly checkout?: Checkout | undefined;
  readonly onHistory?: (() => void) | undefined;
  readonly branchLocked?: boolean;
  readonly className?: string;
}) {
  return checkout === undefined ? null : (
    <span className={className}>
      <CheckoutSummary checkout={checkout} branchLast branchTone={ROW_BRANCH_TONE} onHistory={onHistory} branchLocked={branchLocked} />
    </span>
  );
}

export function SessionRowTime({ updatedAt }: { readonly updatedAt: string }) {
  const display = useDisplayFormat();
  return (
    <time dateTime={updatedAt} title={display.formatTime(updatedAt)} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {display.formatShort(updatedAt)}
    </time>
  );
}
