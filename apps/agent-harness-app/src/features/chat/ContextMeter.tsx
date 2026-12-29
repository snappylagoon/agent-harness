import { FadeText } from "@/components/ui/fade-text";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownWideNarrowIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatTokens, formatUsd, formatUsdShort } from "../../lib/Format";
import { contextMeter } from "./Adapter";
import type { ContextMeter as Meter } from "./Adapter";
import { shownContextWindow } from "./ContextWindow";
import { METER_COMPACT } from "./ComposerCompact";
import { RING_CIRCUMFERENCE, RING_RADIUS, RING_SIZE, RING_STROKE, ringColor, ringDashOffset, ringFraction, ringWarnT } from "./ContextRing";
import type { ContextMeasure, ContextTone } from "./Adapter";


function pendingSummary(data: ContextMeasure): string {
  const prior = data.runtime?.previous;
  if (!prior) return "Waiting for the first context reading";
  const size = prior.window ? ` / ${formatTokens(prior.window)}` : "";
  return `Previous turn: ${formatTokens(prior.used)}${size} tokens. Updating...`;
}

const TONE: Readonly<Record<ContextTone, string>> = {
  ok: "",
  warn: "text-amber-600 dark:text-amber-400 [&_[data-slot=progress-indicator]]:bg-amber-500",
  danger: "text-red-600 dark:text-red-400 [&_[data-slot=progress-indicator]]:bg-red-500",
};

const PREVIEW_TONE: Readonly<Record<ContextTone, string>> = {
  ok: "",
  warn: "[&_[data-slot=progress-track]]:bg-amber-500/20 [&_[data-slot=progress-indicator]]:bg-amber-500",
  danger: "[&_[data-slot=progress-track]]:bg-red-500/20 [&_[data-slot=progress-indicator]]:bg-red-500",
};

const triggerText = (trigger: NonNullable<Meter["trigger"]>): string => `Compacts at ${formatTokens(trigger.tokens)} tokens (${Math.round(trigger.fraction * 100)}%)`;

function TriggerNote({ trigger }: { readonly trigger: Meter["trigger"] }) {
  return trigger === null ? null : <p data-compaction-trigger className="text-xs text-muted-foreground">{triggerText(trigger)}</p>;
}

/** A line across the ring at the compaction trigger, clockwise from the top like the arc. */
function TriggerTick({ fraction }: { readonly fraction: number }) {
  const center = RING_SIZE / 2;
  return (
    <line
      data-slot="context-ring-trigger"
      x1={center}
      y1={0}
      x2={center}
      y2={RING_STROKE}
      strokeWidth={1.5}
      className="stroke-foreground"
      transform={`rotate(${fraction * 360} ${center} ${center})`}
    />
  );
}

function Cost({ value }: { value: string | number | null | undefined }) {
  if (value === null || value === undefined) {
    return <>-</>;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-default" />}>{formatUsdShort(value)}</TooltipTrigger>
      <TooltipContent>{formatUsd(value)}</TooltipContent>
    </Tooltip>
  );
}

const COLUMNS = "grid grid-cols-[1fr_6.5rem_5.5rem] items-baseline gap-x-2";

export function sourceNote(measure: Pick<ContextMeasure, "source" | "reported" | "model" | "estimatedTokens" | "totalTokens"> & { readonly notRecorded?: readonly string[] }): string {
  if (measure.source === "transcript") {
    if (measure.notRecorded !== undefined && measure.notRecorded.length === 0) {
      return "Estimated from the compacted transcript (plus the system prompt, skills, and tool definitions from the last request) until the next model call reports exact usage.";
    }
    return "Not recorded for this session: it was made before the content of each request was kept. The messages are measured from the stored transcript; the system prompt, the skills and the tool definitions were never stored with them, so they are not counted here.";
  }
  const model = measure.model === null || measure.model === undefined ? "" : ` to ${measure.model}`;
  return measure.reported
    ? `The last request${model}: the total is what the provider counted. The split is an estimate, scaled to that total${Math.abs(measure.estimatedTokens - measure.totalTokens) > measure.totalTokens / 4 ? ` (the rough count of the whole was ~${measure.estimatedTokens})` : ""}.`
    : `The last request${model}: the provider reported no count, so every number is an estimate.`;
}

export function ContextBreakdown({ data, window }: { data: ContextMeasure; window: number | null }) {
  const [bySize, setBySize] = useState(false);
  const meter = contextMeter(data, window, { bySize });
  const approx = data.reported ? "" : "~";
  const summary = meter.window === null ? `${approx}${formatTokens(meter.tokens)} tokens` : `${approx}${formatTokens(meter.tokens)} / ${formatTokens(meter.window)} tokens (${meter.percent}%)`;
  if (data.runtime) {
    return (
      <div data-slot="context-breakdown" className="flex flex-col gap-3">
        <p className="font-medium">{[data.model, data.runtime.reasoning].filter(Boolean).join(" · ")}</p>
        {data.runtime.status === "pending" ? <p>{pendingSummary(data)}</p> :
          meter.percent === null ? <p>{summary} used ? window unknown</p> :
          <Progress value={meter.percent} aria-label="Context window used">
            <ProgressLabel>Context window used</ProgressLabel>
            <ProgressValue>{() => summary}</ProgressValue>
          </Progress>}
        <p className="text-xs text-muted-foreground">The harness reports context usage separately from cumulative token usage. It does not report a breakdown by message type.</p>
      </div>
    );
  }
  const recorded = data.source === "last_request";
  return (
    <div data-slot="context-breakdown" className={`flex flex-col gap-3 ${TONE[meter.tone]}`}>
        {meter.percent === null ? (
          <p className="text-muted-foreground">The context window of this model is not known, so there is no share of it to show.</p>
        ) : (
          <Progress value={meter.percent} aria-label="Context window used">
            <ProgressLabel>Context window used</ProgressLabel>
            <ProgressValue>{() => summary}</ProgressValue>
          </Progress>
        )}
        <TriggerNote trigger={meter.trigger} />
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Context now: what the next request carries</span>
          <Button type="button" variant="ghost" size="xs" aria-pressed={bySize} onClick={() => setBySize(!bySize)}>
            <ArrowDownWideNarrowIcon data-icon="inline-start" />
            Sort by size
          </Button>
        </div>
        <ul className="flex flex-col gap-1.5 text-xs" aria-label="Context by kind">
          {meter.rows.map((row) => {
            const approxMark = recorded && data.reported ? "" : "~";
            const cells = row.notRecorded ? (
              <span className="col-span-2 text-right text-muted-foreground">not recorded</span>
            ) : (
              <>
                <span className="text-right tabular-nums text-muted-foreground">
                  {approxMark}
                  {formatTokens(row.tokens)} ({row.percent}%)
                </span>
                <span className="text-right tabular-nums text-muted-foreground">{recorded ? <Cost value={row.costUsd} /> : "-"}</span>
              </>
            );
            return (
              <li key={row.kind} data-kind={row.kind} className="flex flex-col gap-0.5">
                {row.parts.length > 0 ? (
                  <details>
                    <summary className={`${COLUMNS} cursor-pointer select-none`}>
                      <span>
                        {row.label} <span className="text-muted-foreground">({row.parts.length})</span>
                      </span>
                      {cells}
                    </summary>
                    <ul className="mt-1 flex flex-col gap-0.5 pl-3" aria-label={`${row.label} in detail`}>
                      {row.parts.map((part) => (
                        <li key={part.name} data-part={part.name} className={COLUMNS}>
                          <FadeText className="min-w-0">{part.name}</FadeText>
                          <span className="text-right tabular-nums text-muted-foreground">
                            {approxMark}
                            {formatTokens(part.tokens)}
                          </span>
                          <span className="text-right tabular-nums text-muted-foreground">{recorded ? <Cost value={part.costUsd} /> : "-"}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <div className={COLUMNS}>
                    <span>{row.label}</span>
                    {cells}
                  </div>
                )}
                <span className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <span className="block h-full bg-primary" style={{ width: `${row.notRecorded ? 0 : row.percent}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 border-t pt-2 text-xs">
          <dt>Total</dt>
          <dd className="tabular-nums" data-total>
            {approx}
            {formatTokens(meter.tokens)}
            {meter.window === null ? "" : ` of ${formatTokens(meter.window)}`}
            {recorded ? <>, <Cost value={data.inputCostUsd} /></> : ""}
          </dd>
          {recorded && data.outputTokens !== null ? (
            <>
              <dt className="text-muted-foreground">Output of that call</dt>
              <dd className="tabular-nums text-muted-foreground">
                {formatTokens(data.outputTokens)}, <Cost value={data.outputCostUsd} />
              </dd>
            </>
          ) : null}
        </dl>
        <p className="text-xs text-muted-foreground">
          {sourceNote(data)} {recorded && data.inputCostUsd === null ? "Cost is not shown: this model has no price." : ""}
        </p>
    </div>
  );
}

export function ContextMeter({ sessionId, timelineId, window, route = null, open, onOpenChange }: { sessionId: string; timelineId: string | null; window: number | null; route?: string | null; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const client = useClient();
  const [localOpen, setLocalOpen] = useState(false);
  const detailsOpen = open ?? localOpen;
  const measure = useQuery({
    queryKey: keys.sessions.context(sessionId, timelineId),
    queryFn: () => client.sessions.context.measure({ sessionId, ...(timelineId === null ? {} : { timelineId }) }),
  });
  if (measure.data === undefined) {
    return null;
  }
  const data = measure.data as ContextMeasure;
  const shown = shownContextWindow(data, window, route ?? "");
  const meter = contextMeter(data, shown);
  const pending = data.runtime?.status === "pending";
  const previous = data.runtime?.previous;
  const fraction = pending ? (previous ? ringFraction(previous.used, previous.window) : null) : ringFraction(meter.tokens, meter.window);
  const approx = data.reported ? "" : "~";
  const previewSummary = pending ? pendingSummary(data) : meter.window === null ? `${approx}${formatTokens(meter.tokens)} tokens · window unknown` : `${approx}${formatTokens(meter.tokens)}/${formatTokens(meter.window)} (${meter.percent}%)`;
  const label = pending ? previewSummary : fraction === null || meter.window === null ? `Context window: ${approx}${formatTokens(meter.tokens)} tokens, window unknown` : `Context window: ${Math.round(fraction * 100)}% used, ${approx}${formatTokens(meter.tokens)} of ${formatTokens(meter.window)} tokens`;
  const center = RING_SIZE / 2;
  return (
    <Popover open={detailsOpen} onOpenChange={(next) => { setLocalOpen(next); onOpenChange?.(next); }}>
      <Tooltip disabled={detailsOpen}>
        <TooltipTrigger
          delay={100}
          render={<PopoverTrigger render={<button type="button" data-tone={meter.tone} aria-label={label} className={`flex items-center rounded-full p-0.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${METER_COMPACT}`} />} />}
        >
          <svg data-slot="context-ring" width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} aria-hidden="true" focusable="false">
            <circle cx={center} cy={center} r={RING_RADIUS} fill="none" strokeWidth={RING_STROKE} className="stroke-muted-foreground/25" />
            {fraction === null || fraction === 0 ? null : (
              <circle
                data-slot="context-ring-arc"
                cx={center}
                cy={center}
                r={RING_RADIUS}
                fill="none"
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={ringDashOffset(fraction)}
                transform={`rotate(-90 ${center} ${center})`}
                style={{ stroke: ringColor(ringWarnT(fraction)), opacity: pending ? 0.45 : 1 }}
              />
            )}
            {meter.trigger === null ? null : <TriggerTick fraction={meter.trigger.fraction} />}
          </svg>
        </TooltipTrigger>
        <TooltipContent side="top" hideArrow className="w-80 max-w-[calc(100vw-2rem)] rounded-lg bg-popover p-4 text-popover-foreground shadow-md ring-1 ring-foreground/10">
          <div data-slot="context-preview" className="w-full">
            {pending || meter.percent === null ? (
              <div className="flex items-center justify-between gap-4 text-sm">
                <span className="font-medium">Context</span>
                <span className="text-muted-foreground">{previewSummary}</span>
              </div>
            ) : (
              <Progress value={meter.percent} aria-label="Context window used" className={PREVIEW_TONE[meter.tone]}>
                <ProgressLabel>Context</ProgressLabel>
                <ProgressValue>{() => previewSummary}</ProgressValue>
              </Progress>
            )}
            <TriggerNote trigger={meter.trigger} />
          </div>
        </TooltipContent>
      </Tooltip>
      <PopoverContent aria-label="Context details" className="w-[26rem] max-w-[calc(100vw-2rem)]" side="top">
        <ContextBreakdown data={data} window={shown} />
      </PopoverContent>
    </Popover>
  );
}
