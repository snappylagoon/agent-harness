import { useQuery } from "@tanstack/react-query";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatTokens } from "../../lib/Format";
import type { ContextComponent } from "../chat/Adapter";
import type { InspectResult } from "./InspectPanel";

export type ContextShareRow = { readonly kind: string; readonly tokens: number; readonly share: number };

/** The tokens of the components added up per kind, largest first; the share is a fraction of the total. */
export function contextShares(components: readonly ContextComponent[]): readonly ContextShareRow[] {
  const byKind = new Map<string, number>();
  for (const part of components) byKind.set(part.kind, (byKind.get(part.kind) ?? 0) + part.tokens);
  const total = [...byKind.values()].reduce((sum, tokens) => sum + tokens, 0);
  return [...byKind]
    .map(([kind, tokens]) => ({ kind, tokens, share: total === 0 ? 0 : tokens / total }))
    .sort((x, y) => y.tokens - x.tokens);
}

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;
const color = (index: number): string => `var(--chart-${(index % 5) + 1})`;

/** The components of the last request of the chosen turn, and the provider's count next to the estimate. */
export function ContextSection({ sessionId, inspect, turnId }: { readonly sessionId: string; readonly inspect: InspectResult; readonly turnId: string | null }) {
  const client = useClient();
  const measure = useQuery({
    queryKey: keys.sessions.context(sessionId, null),
    queryFn: () => client.sessions.context.measure({ sessionId }),
  });
  const turn = inspect.turns.find((one) => one.id === turnId) ?? inspect.turns[inspect.turns.length - 1];
  const step = turn?.steps[turn.steps.length - 1];
  if (step === undefined) {
    return <p data-testid="inspect-context" className="p-3 text-sm text-muted-foreground">This turn made no model call, so it has no context to show.</p>;
  }
  const rows = contextShares(step.components);
  const counted = measure.data;
  return (
    <div data-testid="inspect-context" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 text-sm">
      <div role="img" aria-label="Context by kind" data-slot="context-bar" className="flex h-3 w-full shrink-0 overflow-hidden rounded-full bg-muted">
        {rows.map((row, index) => <span key={row.kind} data-kind={row.kind} title={`${row.kind}: ${percent(row.share)}`} style={{ width: `${row.share * 100}%`, background: color(index) }} />)}
      </div>
      <Table data-slot="context-kinds">
        <TableHeader>
          <TableRow>
            <TableHead>Kind</TableHead>
            <TableHead className="text-right">Tokens</TableHead>
            <TableHead className="text-right">Share</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={row.kind} data-kind={row.kind}>
              <TableCell><span aria-hidden className="mr-2 inline-block size-2 rounded-sm" style={{ background: color(index) }} />{row.kind}</TableCell>
              <TableCell className="text-right tabular-nums">{formatTokens(row.tokens)}</TableCell>
              <TableCell className="text-right tabular-nums">{percent(row.share)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {counted === undefined ? null : (
        <dl data-slot="context-count" aria-label="Provider count and estimate" className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">{counted.reported ? "Provider's count" : "Provider's count (none reported)"}</dt>
          <dd data-quantity="reported">{counted.reported ? formatTokens(counted.totalTokens) : "-"}</dd>
          <dt className="text-muted-foreground">Estimate</dt>
          <dd data-quantity="estimated">{formatTokens(counted.estimatedTokens)}</dd>
          {counted.notRecorded.length === 0 ? null : (
            <>
              <dt className="text-muted-foreground">Not recorded</dt>
              <dd data-quantity="not-recorded">{counted.notRecorded.join(", ")}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
