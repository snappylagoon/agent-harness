import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";

import { LoadNotice } from "@/components/LoadNotice";
import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { isLoaded, loadState } from "../../client/LoadState";
import { keys } from "../../client/Query";
import { GROUPS, GROUP_LABEL, capabilityBadges, chartRows, costText, estimate, priceRows, sumCosts } from "../../features/cost/Cost";
import type { Group } from "../../features/cost/Cost";
import { SessionSelect, useChosenSession } from "../../features/sessions/SessionSelect";
import { messageOf } from "../../lib/Errors";
import { formatUsd } from "../../lib/Format";

// Screen 7: what the models cost (price lists), what a session and each of its turns cost, and the usage report of the caller.

// Recharts is a chunk of its own: loaded when a report has rows to draw, never in the first load.
const UsageChart = lazy(() => import("../../features/cost/UsageChart"));

const Heading = ({ children }: { children: string }) => <h3 className="mb-2 text-base font-medium">{children}</h3>;

function ModelsTable() {
  const client = useClient();
  const models = useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items });
  return (
    <section aria-label="Models">
      <Heading>Models and prices</Heading>
      <LoadNotice state={loadState(models)} error={models.error} emptyNow={false} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Model</TableHead>
            <TableHead>Address</TableHead>
            <TableHead>Capabilities</TableHead>
            <TableHead>Prices per million tokens</TableHead>
            <TableHead>1,000 in + 500 out</TableHead>
            <TableHead>State</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {models.data?.map((offering) => {
            const rows = priceRows(offering.pricing);
            const sample = estimate(offering.pricing, 1000, 500);
            return (
              <TableRow key={offering.address} data-model={offering.address}>
                <TableCell>{offering.name ?? offering.modelId}</TableCell>
                <TableCell><code className="font-mono text-xs">{offering.address}</code></TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1">
                    {capabilityBadges(offering.capabilities).map((name) => (
                      <Badge key={name} variant="secondary">{name}</Badge>
                    ))}
                  </span>
                </TableCell>
                <TableCell>
                  {rows.length === 0 ? <span className="text-muted-foreground">no price</span> : rows.map((row) => `${row.label} ${row.perMillion}`).join(", ")}
                  {offering.discount === null ? "" : `, discount ${Math.round(offering.discount * 100)}%`}
                </TableCell>
                <TableCell>{sample === null ? "-" : formatUsd(sample)}</TableCell>
                <TableCell>
                  <Badge variant={offering.deprecated || !offering.enabled ? "outline" : "default"}>{offering.deprecated ? "deprecated" : offering.enabled ? "enabled" : "disabled"}</Badge>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function SessionCostTable() {
  const client = useClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const sessionId = useChosenSession(chosen, null);
  const usage = useQuery({ queryKey: keys.usage.session(sessionId ?? ""), queryFn: () => client.sessions.usage({ sessionId: sessionId! }), enabled: sessionId !== null });
  const transcript = useQuery({
    queryKey: keys.usage.turns(sessionId ?? ""),
    queryFn: () => client.sessions.transcript({ sessionId: sessionId!, limit: 200 }),
    enabled: sessionId !== null,
  });
  const turns = transcript.data?.items ?? [];
  const sum = sumCosts(turns.map((item) => (item.turn.costUsd === null ? null : String(item.turn.costUsd))));
  return (
    <section aria-label="Cost of a session" className="mt-6">
      <Heading>Cost of a session</Heading>
      <SessionSelect value={sessionId} onChange={setChosen} />
      {usage.data === undefined ? null : (
        <p className="my-2">
          Whole session (every branch), used in total: {usage.data.tokens} tokens over {usage.data.turns} turns ({usage.data.inputTokens} in, {usage.data.outputTokens} out), <strong>{costText(usage.data.costUsd, usage.data.unpricedTurns, usage.data.turns)}</strong>
        </p>
      )}
      <LoadNotice state={loadState(usage)} error={usage.error} emptyNow={false} />
      <Table>
        <TableHeader>
          <TableRow><TableHead>Turn</TableHead><TableHead>Input</TableHead><TableHead>Output</TableHead><TableHead>Cost</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {turns.map((item) => (
            <TableRow key={item.turn.id}>
              <TableCell>{item.turn.depth}</TableCell>
              <TableCell>{item.turn.inputTokens}</TableCell>
              <TableCell>{item.turn.outputTokens}</TableCell>
              <TableCell>{formatUsd(item.turn.costUsd)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        {turns.length === 0 ? null : (
          <TableFooter>
            <TableRow><TableCell colSpan={3}>This branch</TableCell><TableCell>{formatUsd(sum.total)}{sum.unpriced === 0 ? "" : ` (${sum.unpriced} not priced)`}</TableCell></TableRow>
          </TableFooter>
        )}
      </Table>
    </section>
  );
}

function UsageReport() {
  const client = useClient();
  const [groupBy, setGroupBy] = useState<Group>("none");
  const [labelKey, setLabelKey] = useState("model");
  const report = useQuery({
    queryKey: keys.usage.report(groupBy, labelKey),
    queryFn: () => client.usage.report({ groupBy, ...(groupBy === "label" ? { labelKey } : {}) }),
  });
  const active = useQuery({ queryKey: keys.usage.active, queryFn: () => client.usage.active({}) });
  const rows = report.data?.rows ?? [];
  return (
    <section aria-label="Usage report" className="mt-6">
      <Heading>Usage</Heading>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="text-sm">Group</span>
        <Select items={GROUP_LABEL} value={groupBy} onValueChange={(value) => setGroupBy(value as Group)}>
          <SelectTrigger aria-label="Group usage">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GROUPS.map((group) => (
              <SelectItem key={group} value={group}>{GROUP_LABEL[group]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {groupBy === "label" ? <Input className="w-40" aria-label="Label key" value={labelKey} onChange={(event) => setLabelKey(event.target.value)} /> : null}
        <span className="text-sm text-muted-foreground">{active.data === undefined ? "" : `${active.data.total} turns running now`}</span>
      </div>
      <LoadNotice state={loadState(report)} error={report.error} emptyNow={false} />
      {rows.length === 0 ? null : (
        <Suspense fallback={<Skeleton className="mb-3 h-48 w-full" />}>
          <UsageChart rows={chartRows(rows)} />
        </Suspense>
      )}
      <Table>
        <TableHeader>
          <TableRow><TableHead>{GROUP_LABEL[groupBy]}</TableHead><TableHead>Sessions</TableHead><TableHead>Turns</TableHead><TableHead>Input</TableHead><TableHead>Output</TableHead><TableHead>Cost</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key ?? "all"}>
              <TableCell>{row.key ?? "all sessions"}</TableCell>
              <TableCell>{row.sessions}</TableCell>
              <TableCell>{row.turns}</TableCell>
              <TableCell>{row.inputTokens}</TableCell>
              <TableCell>{row.outputTokens}</TableCell>
              <TableCell>{formatUsd(row.costUsd)}{row.unpricedTurns === 0 ? "" : ` (${row.unpricedTurns} not priced)`}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {isLoaded(loadState(report)) && rows.length === 0 ? <p className="text-muted-foreground">No turn has run yet.</p> : null}
    </section>
  );
}

export function ModelsScreen() {
  return (
    <div className="models">
      <header className="mb-4">
        <h2 className="text-lg font-semibold">Models and usage</h2>
      </header>
      <ModelsTable />
      <SessionCostTable />
      <UsageReport />
    </div>
  );
}
