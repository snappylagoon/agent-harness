import { rowView } from "./Agents";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { StateBadge } from "../subagents/StateBadge";
import { useDelegates } from "../subagents/useDelegates";
import { sessionTabId } from "../tabs/Tabs";
import { openAgentSession, useChatTabs } from "../tabs/useChatTabs";

// The sub-agents of the open chat (nested ones too), nested under its row in the sidebar list. Mounted for ONE row (the open chat's root), so the
// list makes one `sessions.delegates` read (`useDelegates`, shared with the Agents pane), never one per row. A click opens the child as a tab of the root chat, like a row of the Agents pane.

export function NestedChildren({ rootId, currentId }: { rootId: string; currentId: string | null }) {
  const children = (useDelegates({ sessionId: rootId }).data ?? []).map(rowView);
  const { active } = useChatTabs(rootId, "");
  if (children.length === 0) {
    return null;
  }
  const open = (childId: string, name: string): void => {
    navigate(pathFor(SESSION_ROUTE, { id: openAgentSession(rootId, childId, name) }));
  };
  return (
    <ul aria-label="Sub-agents" className="ml-5 flex flex-col gap-0.5 border-l border-sidebar-border pl-1.5">
      {children.map((child) => {
        return (
          <li key={child.id} data-slot="nested-agent" data-session={child.id} data-state={child.view.state}>
            <button
              type="button"
              aria-current={child.id === currentId || active === sessionTabId(child.id) ? "page" : undefined}
              onClick={() => open(child.id, child.name)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground"
            >
              <span className="min-w-0 flex-1 truncate">{child.name}</span>
              <StateBadge view={child.view} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
