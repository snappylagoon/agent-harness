import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatCacheHit, formatTokens } from "../../lib/Format";
import { ContextBreakdown } from "../chat/ContextMeter";
import type { ContextMeasure } from "../chat/Adapter";
import { costText } from "./Cost";

// The two quantities of a session, each said by name (docs/specs/investigations/CONTEXT_ACCOUNTING.md): "Context now" is the size of the next
// request (what the composer's meter shows: the same query), "Used in total" is every token the calls billed and what they cost. They are
// different numbers on purpose: a session that has made many calls has used far more than it holds. They used to sit in the chat header; they
// are in the session settings now, with the table of what the context is made of (the meter's own card, `ContextBreakdown`).

export function SessionUsage({ sessionId, timelineId, window }: { sessionId: string; timelineId: string | null; window: number | null }) {
  const client = useClient();
  const usage = useQuery({ queryKey: keys.usage.session(sessionId), queryFn: () => client.sessions.usage({ sessionId }) });
  const context = useQuery({
    queryKey: keys.sessions.context(sessionId, timelineId),
    queryFn: () => client.sessions.context.measure({ sessionId, ...(timelineId === null ? {} : { timelineId }) }),
  });
  const now = context.data;
  const approx = now === undefined || now.reported ? "" : "~";
  return (
    <section aria-label="Usage and context" className="flex flex-col gap-2 rounded-lg border p-4">
      <h4 className="text-sm font-medium">Usage and context</h4>
      {usage.data === undefined || usage.data.turns === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing used yet: this session has run no turn.</p>
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Context now</dt>
          <dd data-quantity="context-now">{now === undefined ? "..." : `${approx}${formatTokens(now.totalTokens)}${window === null ? "" : ` of ${formatTokens(window)}`}`}</dd>
          <dt className="text-muted-foreground">Used in total</dt>
          <dd data-quantity="used-in-total">{formatTokens(usage.data.tokens)} tokens</dd>
          <dt className="text-muted-foreground">Turns</dt>
          <dd>{usage.data.turns}</dd>
          <dt className="text-muted-foreground">Cache hit</dt>
          <dd data-quantity="cache-hit">{formatCacheHit(usage.data) ?? "-"}</dd>
          <dt className="text-muted-foreground">Cost</dt>
          <dd>{costText(usage.data.costUsd, usage.data.unpricedTurns, usage.data.turns)}</dd>
        </dl>
      )}
      {now === undefined || usage.data === undefined || usage.data.turns === 0 ? null : (
        <details className="text-sm" data-slot="context-components">
          <summary className="cursor-pointer font-medium">What the context is made of</summary>
          <div className="mt-2">
            <ContextBreakdown data={now as ContextMeasure} window={window} />
          </div>
        </details>
      )}
    </section>
  );
}
