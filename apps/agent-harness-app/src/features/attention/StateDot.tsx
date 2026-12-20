import { cn } from "cn";
import { AttentionState, LABEL_OF } from "./Attention";

const COLOR: Readonly<Record<AttentionState, string>> = {
  [AttentionState.NeedsYou]: "bg-amber-500",
  [AttentionState.Working]: "bg-sky-500 animate-pulse",
  [AttentionState.DoneUnseen]: "bg-emerald-500",
};

export function StateDot({ state, className }: { state: AttentionState; className?: string }) {
  return <span role="img" aria-label={LABEL_OF[state]} data-attention-dot={state} className={cn("inline-block size-2 shrink-0 rounded-full", COLOR[state], className)} />;
}
