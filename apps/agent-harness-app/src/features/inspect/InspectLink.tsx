import type { ReactNode } from "react";

import { inspect } from "./Inspect";
import type { Inspected } from "./Inspect";

/** A name in a list that opens the inspect dialog on what it names: the row's own text, as a button. */
export function InspectLink({ target, what, className, children }: { target: Inspected; what: string; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={`Inspect ${what}`}
      data-slot="inspect-link"
      className={`cursor-pointer rounded-sm text-left underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring/50 ${className ?? ""}`}
      onClick={() => inspect(target)}
    >
      {children}
    </button>
  );
}
