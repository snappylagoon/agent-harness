import { Button } from "@/components/ui/button";
import { InputGroupButton } from "@/components/ui/input-group";
import { Tip } from "../sidebar/Tip";

// Stop: a round red button with a filled square. One look for the composer's Stop and the small one on the streaming message; both call
// `turns.cancel` through `onStop`.

const classes = "rounded-full bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/40";

function Square({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className}>
      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  );
}

/** In the composer's footer, beside Send and Queue. */
export function ComposerStop({ onStop }: { onStop: () => void }) {
  return (
    <Tip label="Stop">
      <InputGroupButton type="button" size="icon-sm" aria-label="Stop" className={classes} onClick={onStop}>
        <Square className="size-4" />
      </InputGroupButton>
    </Tip>
  );
}

/** On the message that is streaming. */
export function MessageStop({ onStop }: { onStop: () => void }) {
  return (
    <Tip label="Stop">
      <Button type="button" size="icon-xs" aria-label="Stop" className={classes} onClick={onStop}>
        <Square className="size-3.5" />
      </Button>
    </Tip>
  );
}
