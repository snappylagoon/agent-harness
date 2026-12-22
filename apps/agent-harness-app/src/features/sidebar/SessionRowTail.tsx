import { useDisplayFormat } from "../localization/DisplayFormat";
import { CheckoutSummary, type Checkout } from "../workspaces/ProjectCheckouts";

export function SessionRowCheckout({ checkout, onHistory, className = "min-w-0 [&_button]:relative [&_button]:z-10" }: {
  readonly checkout?: Checkout | undefined;
  readonly onHistory?: (() => void) | undefined;
  readonly className?: string;
}) {
  return checkout === undefined ? null : (
    <span className={className}>
      <CheckoutSummary checkout={checkout} branchLast onHistory={onHistory} />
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
