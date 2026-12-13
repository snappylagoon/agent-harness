import { ShieldQuestionIcon } from "lucide-react";

import { ATTENTION_TEXT } from "./Attention";
import { openBlocked, useAttention } from "./useAttention";

/** The sessions that wait on a person, every project: a click focuses or opens the pane. Nothing is drawn when none waits. */
export function NeedsYou() {
  const { count, items } = useAttention();
  if (count === 0) {
    return null;
  }
  const seen = new Set<string>();
  const first = items.filter((item) => (seen.has(item.sessionId) ? false : (seen.add(item.sessionId), true)));
  return (
    <section aria-label={ATTENTION_TEXT.needsYou} data-needs-you="true" className="flex flex-col gap-0.5 px-2 pb-1">
      <h3 className="px-2 text-xs font-medium text-amber-700 dark:text-amber-400">
        {ATTENTION_TEXT.needsYou} <span className="tabular-nums">{count}</span>
      </h3>
      <ul className="flex flex-col gap-0.5">
        {first.map((item) => (
          <li key={item.sessionId}>
            <button type="button" data-needs-you-session={item.sessionId} onClick={() => openBlocked(item.sessionId)} className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50">
              <ShieldQuestionIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
