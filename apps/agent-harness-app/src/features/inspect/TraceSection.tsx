import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { formatTokens, formatUsdShort } from "../../lib/Format";
import { Link, pathFor } from "../../router/Router";
import { TRACE_ROUTE } from "../../screens/traces/paths";
import { DetailDialog } from "./DetailDialog";
import type { InspectResult } from "./InspectPanel";
import { TraceMarker, traceRows } from "./TraceLayout";
import type { TraceBar, TraceRow, TraceTurn } from "./TraceLayout";

const MARKER_LABEL: Record<TraceMarker, string> = { [TraceMarker.PromptChange]: "Prompt changed", [TraceMarker.Compaction]: "Compaction" };
const OUTCOME_CLASS = { ok: "bg-emerald-600 dark:bg-emerald-500", error: "bg-red-600 dark:bg-red-500", no_result: "bg-amber-600 dark:bg-amber-500" } as const;

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

function Bar({ bar, label, className }: { readonly bar: TraceBar; readonly label: string; readonly className: string }) {
  return (
    <div className="relative h-2 rounded-sm bg-muted/50">
      {bar.offsetPct === null || bar.widthPct === null ? null : (
        <div role="img" aria-label={label} title={label} className={`absolute inset-y-0 rounded-sm ${className}`} style={{ left: `${bar.offsetPct}%`, width: `${bar.widthPct}%` }} />
      )}
      {bar.offsetPct === null ? <span role="img" aria-label={label} className="sr-only" /> : null}
    </div>
  );
}

function StepRow({ row, onRaw }: { readonly row: TraceRow; readonly onRaw: () => void }) {
  return (
    <li data-testid="inspect-trace-step" data-step={row.step} className="flex flex-col gap-1 border-b px-3 py-2 text-sm">
      <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
        <span className="font-medium">Step {row.step}</span>
        <span className="min-w-0 truncate text-muted-foreground" title={row.model}>{row.model}</span>
        {row.markers.map((marker) => (
          <span key={marker} data-marker={marker} className="shrink-0 rounded-sm border px-1 text-xs">{MARKER_LABEL[marker]}</span>
        ))}
        <Button type="button" variant="ghost" size="xs" className="ml-auto shrink-0" aria-label={`Show raw step ${row.step}`} onClick={onRaw}>Show raw</Button>
      </div>
      <Bar bar={row.modelBar} className="bg-sky-600 dark:bg-sky-400" label={`Model call ${row.step}: ${row.modelMs === null ? "unknown time" : seconds(row.modelMs)}`} />
      {row.toolBars.map((call, at) => (
        <Bar key={at} bar={call} className={OUTCOME_CLASS[call.outcome]} label={`Tool call ${call.toolName}: ${call.outcome}`} />
      ))}
      <div className="flex gap-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        <span>In {formatTokens(row.inputTokens)}</span>
        <span>Cached {formatTokens(row.cachedTokens)}</span>
        <span>Out {formatTokens(row.outputTokens)}</span>
        <span>Cost {formatUsdShort(row.costUsd)}</span>
        <span className="truncate">Stop {row.stopReason ?? "-"}</span>
      </div>
    </li>
  );
}

function Header({ sessionId, turn }: { readonly sessionId: string; readonly turn: TraceTurn }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs text-muted-foreground tabular-nums">
      <p className="min-w-0 truncate" aria-label="Turn totals">
        {turn.state} · {seconds(turn.durationMs)} · {formatTokens(turn.tokens)} tokens · {formatUsdShort(turn.costUsd)}
      </p>
      <Link
        to={pathFor(TRACE_ROUTE, { sessionId, turnId: turn.id })}
        className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground underline-offset-4 hover:underline"
      >
        <span>Open trace</span>
        <ArrowUpRightIcon aria-hidden className="size-3" />
      </Link>
    </div>
  );
}

/** The model calls and tool calls of the chosen turn, one row per step on the turn's time axis. */
export function TraceSection({ sessionId, inspect, turnId }: { readonly sessionId: string; readonly inspect: InspectResult; readonly turnId: string | null }) {
  const [raw, setRaw] = useState<TraceRow | null>(null);
  const turn = inspect.turns.find((one) => one.id === turnId);
  const rows = turn === undefined ? [] : traceRows(turn);
  return (
    <div data-testid="inspect-trace" data-session={sessionId} data-turn={turnId ?? ""} className="flex min-h-0 flex-1 flex-col overflow-auto">
      {turn === undefined ? <p className="p-3 text-sm text-muted-foreground">No turn to show.</p> : (
        <>
          <Header sessionId={sessionId} turn={turn} />
          {rows.length === 0 ? <p className="p-3 text-sm text-muted-foreground">This turn made no model call.</p> : (
            <ol aria-label="Steps of the turn">
              {rows.map((row) => <StepRow key={row.step} row={row} onRaw={() => setRaw(row)} />)}
            </ol>
          )}
        </>
      )}
      <DetailDialog
        open={raw !== null}
        onOpenChange={(open) => {
          if (!open) setRaw(null);
        }}
        title={raw === null ? "Step" : `Step ${raw.step}`}
        description="The stored record of this model call, as the session inspection returns it."
        fields={[]}
        blocks={raw === null ? [] : [{ label: "Step record", text: JSON.stringify(raw.record, null, 2), language: "json" }]}
      />
    </div>
  );
}
