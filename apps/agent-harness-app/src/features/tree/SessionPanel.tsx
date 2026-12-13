import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Item, ItemContent, ItemDescription } from "@/components/ui/item";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { Markdown } from "../markdown/Markdown";
import { SubAgentTree as SharedTree, useSubAgents } from "../subagents";

// The panel beside a chat: the sub-agent sessions this one started (the tree of features/subagents, shared with the composer's sub-agent menu), the
// branches of the conversation, and its summaries. Everything the agent or a tool wrote is shown through Markdown, which never renders markup.

type SessionRow = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string };

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">{label}</h4>
      {children}
    </section>
  );
}

/** The sub-agent sessions of a lead, as the shared tree under the lead itself; says so when there are none. */
export function SubAgentTree({ session }: { session: SessionRow }) {
  const found = useSubAgents(session.id);
  return (
    <Section label="Sub-agents">
      {found.loaded && found.children.length === 0 ? <p className="text-sm text-muted-foreground">This session started no sub-agents.</p> : null}
      <ul className="list-none">
        <li data-session={session.id} className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Link to={pathFor(SESSION_ROUTE, { id: session.id })} className="underline underline-offset-4 hover:opacity-80">{session.title ?? "Untitled session"}</Link>
            <span className="truncate text-xs text-muted-foreground">
              {session.agentRef}, {session.state}
            </span>
          </div>
          <SharedTree sessionId={session.id} />
        </li>
      </ul>
    </Section>
  );
}

export function Summaries({ sessionId, timelineId }: { sessionId: string; timelineId: string | null }) {
  const client = useClient();
  const summaries = useQuery({
    queryKey: keys.tree.summaries(sessionId, timelineId),
    queryFn: async () => (await client.sessions.summaries.list({ sessionId, ...(timelineId === null ? {} : { timelineId }) })).items,
  });
  return (
    <Section label="Summaries">
      {summaries.isSuccess && summaries.data.length === 0 ? <p className="text-sm text-muted-foreground">No summary yet: the conversation is still short.</p> : null}
      {summaries.data?.map((summary) => (
        <Item key={summary.id} variant="outline" size="sm" className="flex-col items-stretch">
          <ItemContent>
            <ItemDescription>
              Revision {summary.revision}, {summary.turnsCovered} turns, {summary.tokenCount} tokens (replacing {summary.replacedTokenCount})
            </ItemDescription>
            <Markdown>{summary.content}</Markdown>
          </ItemContent>
        </Item>
      ))}
    </Section>
  );
}

type Timeline = { readonly id: string; readonly branchReason: string; readonly createdAt: string };

export function Timelines({ sessionId, timelines, shownId, activeId, onShow }: { sessionId: string; timelines: readonly Timeline[]; shownId: string | null; activeId: string | null; onShow?: (id: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const activate = useMutation({
    mutationFn: (timelineId: string) => client.sessions.update({ sessionId, activeTimelineId: timelineId }),
    onSuccess: () => queries.invalidateQueries({ queryKey: keys.sessions.all }),
    onError: notifyError,
  });
  return (
    <Section label="Branches">
      <ul className="flex list-none flex-col gap-2">
        {timelines.map((timeline, index) => (
          <li key={timeline.id} data-timeline={timeline.id} className="flex flex-wrap items-center gap-1.5">
            <strong className="text-sm">{index === 0 ? "original" : `${timeline.branchReason} ${index}`}</strong>
            {timeline.id === activeId ? <Badge>active</Badge> : null}
            {timeline.id === (shownId ?? activeId) ? <Badge variant="outline">shown</Badge> : null}
            <span className="flex-1" />
            {onShow === undefined ? null : (
            <Button variant="outline" size="xs" onClick={() => onShow(timeline.id)} disabled={timeline.id === (shownId ?? activeId)}>
              Show
            </Button>
            )}
            <Button variant="outline" size="xs" onClick={() => activate.mutate(timeline.id)} disabled={timeline.id === activeId || activate.isPending}>
              Make active
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
