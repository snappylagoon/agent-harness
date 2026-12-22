import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { formatBytes, formatTime, formatTokens, formatUsdShort } from "../../lib/Format";
import type { InspectResult } from "./InspectPanel";

const cell = "text-right tabular-nums";

/** Session facts, then the usage per model and per tool, added up from the stored messages. */
export function OverviewSection({ inspect }: { readonly inspect: InspectResult }) {
  const { session, turns, totals } = inspect;
  const facts: readonly (readonly [string, string])[] = [
    ["Session", session.id],
    ["Title", session.title ?? "-"],
    ["Agent", session.agent],
    ["Session type", session.sessionType],
    ["Created", formatTime(session.createdAt)],
    ["Model of the last turn", session.model ?? "-"],
    ["Turns", String(turns.length)],
  ];
  return (
    <div data-testid="inspect-overview" className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3 text-sm">
      <dl aria-label="Session facts" className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate" title={value}>{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-label="Usage by model" className="flex flex-col gap-1">
        <h4 className="font-medium">Usage by model</h4>
        {totals.byModel.length === 0 ? <p className="text-muted-foreground">No model call yet.</p> : (
          <Table data-slot="usage-by-model">
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead className={cell}>Steps</TableHead>
                <TableHead className={cell}>In</TableHead>
                <TableHead className={cell}>Cache read</TableHead>
                <TableHead className={cell}>Cache write</TableHead>
                <TableHead className={cell}>Out</TableHead>
                <TableHead className={cell}>Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {totals.byModel.map((row) => (
                <TableRow key={row.model} data-model={row.model}>
                  <TableCell className="max-w-32 truncate" title={row.model}>{row.model}</TableCell>
                  <TableCell className={cell}>{row.steps}</TableCell>
                  <TableCell className={cell}>{formatTokens(row.inputTokens)}</TableCell>
                  <TableCell className={cell}>{formatTokens(row.cacheReadTokens)}</TableCell>
                  <TableCell className={cell}>{formatTokens(row.cacheWriteTokens)}</TableCell>
                  <TableCell className={cell}>{formatTokens(row.outputTokens)}</TableCell>
                  <TableCell className={cell}>{formatUsdShort(row.costUsd)}{row.unpricedSteps > 0 ? ` (${row.unpricedSteps} unpriced)` : ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      <section aria-label="Usage by tool" className="flex flex-col gap-1">
        <h4 className="font-medium">Usage by tool</h4>
        {totals.byTool.length === 0 ? <p className="text-muted-foreground">No tool call yet.</p> : (
          <Table data-slot="usage-by-tool">
            <TableHeader>
              <TableRow>
                <TableHead>Tool</TableHead>
                <TableHead className={cell}>Calls</TableHead>
                <TableHead className={cell}>Errors</TableHead>
                <TableHead className={cell}>Argument bytes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {totals.byTool.map((row) => (
                <TableRow key={row.toolName} data-tool={row.toolName}>
                  <TableCell className="max-w-32 truncate" title={row.toolName}>{row.toolName}</TableCell>
                  <TableCell className={cell}>{row.calls}</TableCell>
                  <TableCell className={cell}>{row.errors}</TableCell>
                  <TableCell className={cell}>{formatBytes(row.argumentBytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
