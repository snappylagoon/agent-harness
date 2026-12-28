import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { PagerKind, useOlderMessages } from "./OlderMessages";

/** How close to the top of the steps the reader is when the next older page is read. */
const NEAR_TOP = 200;

/** The head of the oldest loaded work section: it reads older steps as the reader scrolls up. */
export function EarlierSteps({ sessionId, turnId, before, open }: { readonly sessionId: string; readonly turnId: string; readonly before: number; readonly open: boolean }): ReactNode {
  const { state, load } = useOlderMessages(sessionId, turnId, before);
  const opened = useRef(false);
  useEffect(() => {
    if (open && !opened.current && state === PagerKind.Idle) load();
    opened.current = open;
  }, [open, load, state]);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current?.parentElement;
    if (!open || box == null || state !== PagerKind.Idle) return;
    let previous = box.scrollTop;
    const look = (): void => {
      if (box.scrollTop < previous && box.scrollTop <= NEAR_TOP) load();
      previous = box.scrollTop;
    };
    box.addEventListener("scroll", look, { passive: true });
    return () => box.removeEventListener("scroll", look);
  }, [open, load, state]);
  return (
    <div ref={row} className="flex justify-center">
      <Button type="button" variant="ghost" size="xs" data-slot="earlier-steps" disabled={state === PagerKind.Loading} onClick={load}>
        {state === PagerKind.Loading ? "Loading earlier steps…" : state === PagerKind.Failed ? "Could not load earlier steps. Try again" : "Load earlier steps"}
      </Button>
    </div>
  );
}
