import { useDisplayFormat } from "../localization/DisplayFormat";
import { CheckoutSummary, type Checkout } from "../workspaces/ProjectCheckouts";

export function SessionRowTail({ updatedAt, checkout, onHistory }: {
  readonly updatedAt: string;
  readonly checkout?: Checkout | undefined;
  readonly onHistory?: (() => void) | undefined;
}) {
  const display = useDisplayFormat();
  return <>
    {checkout === undefined ? null : <span className="relative z-10 min-w-0 max-w-[55%]">
      <CheckoutSummary checkout={checkout} branchLast onHistory={onHistory} />
    </span>}
    <time dateTime={updatedAt} title={display.formatTime(updatedAt)} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {display.formatShort(updatedAt)}
    </time>
  </>;
}
