import type { InspectResult } from "./InspectPanel";

/** Placeholder: step i4 replaces this file with the trace of the chosen turn. */
export function TraceSection({ sessionId, turnId }: { readonly sessionId: string; readonly inspect: InspectResult; readonly turnId: string | null }) {
  return <div data-testid="inspect-trace" data-session={sessionId} data-turn={turnId ?? ""} className="min-h-0 flex-1 overflow-auto" />;
}
