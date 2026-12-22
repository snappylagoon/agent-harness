import type { InspectResult } from "./InspectPanel";

/** Placeholder: step i5 replaces this file with the stored prompt snapshot of the chosen turn. */
export function PromptSection({ sessionId, turnId }: { readonly sessionId: string; readonly inspect: InspectResult; readonly turnId: string | null }) {
  return <div data-testid="inspect-prompt" data-session={sessionId} data-turn={turnId ?? ""} className="min-h-0 flex-1 overflow-auto" />;
}
