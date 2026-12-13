import { useQuery } from "@tanstack/react-query";

import { Badge } from "@/components/ui/badge";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatRelative } from "../../lib/Format";

// The agent a session is bound to and the agents it had before (`sessions.agent.history`, newest first), in the session settings (docs/AGENTS.md, "In the
// app"). The chip in the composer changes the binding; this section shows it. A session with no binding says it runs as the host's own agent.

export function SessionAgent({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const history = useQuery({ queryKey: keys.sessions.agentHistory(sessionId), queryFn: async () => (await client.sessions.agent.history({ sessionId })).items, retry: false });
  const rows = history.data ?? [];
  const active = rows.find((row) => row.endedAt === null) ?? null;
  return (
    <section aria-label="Agent" className="flex flex-col gap-2 rounded-lg border p-4" data-slot="session-agent">
      <h4 className="text-sm font-medium">Agent</h4>
      <p className="text-sm">
        {active === null ? (
          <span className="text-muted-foreground">No agent: this conversation runs as the host&apos;s own agent.</span>
        ) : (
          <>
            <strong>{active.agentId}</strong> <span className="text-muted-foreground">(revision {active.agentRevision})</span>
          </>
        )}
      </p>
      {rows.length === 0 ? null : (
        <ul aria-label="Agent history" className="flex flex-col gap-1 text-xs text-muted-foreground">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2" data-agent-row={row.agentId}>
              <span className="font-medium text-foreground">{row.agentId}</span>
              <Badge variant={row.endedAt === null ? "default" : "secondary"}>{row.endedAt === null ? "current" : "replaced"}</Badge>
              <span>
                from <time dateTime={row.boundAt ?? undefined}>{row.boundAt === null ? "unknown" : formatRelative(row.boundAt)}</time>
                {row.endedAt === null ? "" : ` to ${formatRelative(row.endedAt)}`}
                {row.boundBy === null ? "" : `, by ${row.boundBy}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
