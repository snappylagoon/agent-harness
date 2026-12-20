import { SubAgentTree } from "./SubAgentTree";
import { summaryLine } from "./States";
import type { SubAgentsOf } from "./useSubAgents";

// The body of the sub-agent menu (lazy: it loads when the chip is first opened): a line that counts the sub-agents by state, then the tree.

export default function SubAgentMenu({ sessionId, found, onNavigate }: { sessionId: string; found: SubAgentsOf; onNavigate: () => void }) {
  return (
    <div className="flex max-h-[min(28rem,calc(var(--available-height,100vh)-1.5rem))] flex-col gap-2">
      <header className="flex shrink-0 flex-col gap-0.5 px-1">
        <h3 className="text-sm font-medium">Sub-agents</h3>
        <p className="text-xs text-muted-foreground">{summaryLine(found.counts)}</p>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-1">
        <SubAgentTree sessionId={sessionId} onNavigate={onNavigate} showDetails />
      </div>
    </div>
  );
}
