import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatShort } from "../../lib/Format";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useSessionActions } from "../sessions/Actions";
import { taskOf } from "./States";
import type { SubAgent } from "./States";

// The sub-agents archived under one lead (the host archives a finished one after its lifetime, docs/JOBS_AND_SUBAGENT_SESSIONS.md, "Lifetime and
// archive"): a collapsed "Archived (n)" group under that lead's live rows. A row opens the conversation (an archived session is read-only there)
// and has Restore, which makes it live again. Only the lead's own archived children are listed, so one never shows under another lead.

export function ArchivedGroup({ archived, onNavigate }: { readonly archived: readonly SubAgent[]; readonly onNavigate?: () => void }) {
  const { restore } = useSessionActions();
  if (archived.length === 0) {
    return null;
  }
  return (
    <details data-slot="archived-sub-agents" className="px-1">
      <summary className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted">
        <ArchiveIcon className="size-3.5" aria-hidden="true" />
        <span>{`Archived (${archived.length})`}</span>
      </summary>
      <ul className="flex list-none flex-col gap-0.5 pt-0.5">
        {archived.map((child) => (
          <li key={child.id} data-slot="archived-sub-agent" data-session={child.id} className="flex items-center gap-1">
            <Link
              to={pathFor(SESSION_ROUTE, { id: child.id })}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted focus-visible:bg-muted"
              {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
            >
              <span className="truncate font-medium">{child.agentRef}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{taskOf(child)}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatShort(child.endedAt ?? child.createdAt)}</span>
            </Link>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Restore ${child.agentRef}`} title="Restore" disabled={restore.isPending} onClick={() => restore.mutate(child.id)}>
              <ArchiveRestoreIcon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
