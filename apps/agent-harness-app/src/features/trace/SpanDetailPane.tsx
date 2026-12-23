import {
  ActivityIcon,
  AlertCircleIcon,
  BoxIcon,
  BracesIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CpuIcon,
  DownloadIcon,
  LayersIcon,
  MessageSquareIcon,
  ShieldCheckIcon,
  SparkleIcon,
  WrenchIcon,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { CodeText } from "../code/CodeText";
import { Markdown } from "../markdown/Markdown";
import { AiIcon } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import { formatRelative, formatTime, formatUsd } from "../../lib/Format";
import { show } from "../../lib/Json";
import {
  TraceSpanKind,
  formatDurationPrecise,
  formatDurationSeconds,
  formatExactCount,
} from "./Explorer";
import type { TraceSpan, VisibleSpanRow } from "./Explorer";
import { HumanReviewPanel } from "./HumanReviewPanel";
import { servedBy } from "./Trace";


const KIND_TILE: Readonly<Record<TraceSpanKind, { readonly bg: string; readonly Icon: typeof BoxIcon }>> = {
  [TraceSpanKind.Session]: { bg: "bg-indigo-600 text-white dark:bg-indigo-500", Icon: BoxIcon },
  [TraceSpanKind.Turn]: { bg: "bg-blue-600 text-white dark:bg-blue-500", Icon: BoxIcon },
  [TraceSpanKind.Model]: { bg: "bg-violet-600 text-white dark:bg-violet-500", Icon: MessageSquareIcon },
  [TraceSpanKind.Tool]: { bg: "bg-orange-600 text-white dark:bg-orange-500", Icon: WrenchIcon },
  [TraceSpanKind.Approval]: { bg: "bg-amber-600 text-white dark:bg-amber-500", Icon: ShieldCheckIcon },
  [TraceSpanKind.Operation]: { bg: "bg-teal-600 text-white dark:bg-teal-500", Icon: CpuIcon },
  [TraceSpanKind.Summary]: { bg: "bg-cyan-600 text-white dark:bg-cyan-500", Icon: LayersIcon },
  [TraceSpanKind.Hook]: { bg: "bg-slate-600 text-white dark:bg-slate-500", Icon: ActivityIcon },
  [TraceSpanKind.Skill]: { bg: "bg-emerald-600 text-white dark:bg-emerald-500", Icon: CheckCircle2Icon },
  [TraceSpanKind.Event]: { bg: "bg-zinc-600 text-white dark:bg-zinc-500", Icon: ActivityIcon },
};

export function SpanKindBadge({ span, size = "sm" }: { readonly span: TraceSpan; readonly size?: "sm" | "md" }) {
  const failed = span.failure !== null;
  const tile = KIND_TILE[span.kind];
  const Icon = failed ? AlertCircleIcon : tile.Icon;
  const dims = size === "md" ? "size-7 rounded-md" : "size-5 rounded-[5px]";
  const iconDims = size === "md" ? "size-4" : "size-3";
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        dims,
        failed ? "bg-destructive text-white" : tile.bg,
      )}
    >
      <Icon className={iconDims} />
    </span>
  );
}

export function SpanRowLabel({ span }: { readonly span: TraceSpan }) {
  if (span.kind === TraceSpanKind.Model && span.modelAddress !== null) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <AiIcon
          modelId={span.modelAddress}
          scope={AiIconScope.Lab}
          className="size-3.5 shrink-0"
          fallback={<SparkleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
        />
        <span className="truncate font-medium">{span.label}</span>
      </span>
    );
  }
  return <span className="truncate font-medium">{span.label}</span>;
}

export function SpanTreeRow({
  row,
  selected,
  onSelect,
  onToggle,
}: {
  readonly row: VisibleSpanRow;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onToggle: () => void;
}) {
  const { span, depth, hasChildren, expanded } = row;
  const dur = formatDurationSeconds(span.durationMs);
  const tok = span.usage !== null && span.usage.totalTokens > 0 ? `${span.usage.totalTokens} tok` : null;
  const summary = [dur, tok].filter((part): part is string => part !== null).join(", ");
  return (
    <div
      data-slot="trace-tree-row"
      data-span-id={span.id}
      data-kind={span.rawKind}
      data-selected={selected ? "true" : undefined}
      style={{ paddingLeft: `${depth * 18 + 8}px` }}
      className={cn(
        "group relative flex min-h-9 items-center gap-1.5 rounded-md pr-2 text-sm transition-colors",
        selected ? "bg-muted text-foreground" : "hover:bg-muted/50",
        span.failure !== null && "text-destructive",
      )}
    >
      {depth > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 w-px bg-border"
          style={{ left: `${(depth - 1) * 18 + 18}px` }}
        />
      ) : null}
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SpanKindBadge span={span} />
        <SpanRowLabel span={span} />
        {summary === "" ? null : (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{summary}</span>
        )}
      </button>
      {hasChildren ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={expanded ? `Collapse ${span.label}` : `Expand ${span.label}`}
          aria-expanded={expanded}
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
        >
          <ChevronRightIcon className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
        </Button>
      ) : null}
    </div>
  );
}

function MetricCell({ label, value, sub }: { readonly label: string; readonly value: string; readonly sub?: string | null }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums text-foreground" title={sub ?? undefined}>
        {value}
      </dd>
    </div>
  );
}

function PromptSnapshotBlock({ sessionId, digest }: { readonly sessionId: string; readonly digest: string }) {
  const client = useClient();
  const snapshot = useQuery({
    queryKey: keys.sessions.promptSnapshot(sessionId, digest),
    queryFn: () => client.sessions.promptSnapshot.get({ sessionId, digest }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (snapshot.data === undefined) return null;
  return (
    <Collapsible className="rounded-md border p-3">
      <CollapsibleTrigger className="flex w-full items-center justify-between text-left text-xs font-medium text-muted-foreground hover:text-foreground">
        <span>Recorded prompt snapshot ({snapshot.data.systemParts.length} system parts, {snapshot.data.tools.length} tools)</span>
        <ChevronRightIcon className="size-3.5" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 flex flex-col gap-2">
        {snapshot.data.systemParts.map((part, idx) => (
          <div key={`${idx}-${part.name}`} className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5 text-xs">
              <Badge variant="secondary">{part.kind}</Badge>
              <span className="font-medium">{part.name}</span>
            </div>
            <CodeText>{part.text}</CodeText>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

const SPAN_TYPE_TITLE: Readonly<Record<TraceSpanKind, string>> = {
  [TraceSpanKind.Session]: "Root span",
  [TraceSpanKind.Turn]: "Turn span",
  [TraceSpanKind.Model]: "LLM span",
  [TraceSpanKind.Tool]: "Tool span",
  [TraceSpanKind.Approval]: "Approval span",
  [TraceSpanKind.Operation]: "Operation span",
  [TraceSpanKind.Summary]: "Compaction span",
  [TraceSpanKind.Hook]: "Hook span",
  [TraceSpanKind.Skill]: "Skill span",
  [TraceSpanKind.Event]: "Event span",
};

function saveJson(filename: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function SpanDetailPane({
  span,
  fallbackTurnId,
  rawJsonOpen,
  onToggleRawJson,
}: {
  readonly span: TraceSpan;
  readonly fallbackTurnId: string | null;
  readonly rawJsonOpen: boolean;
  readonly onToggleRawJson: () => void;
}) {
  const reviewTurnId = span.turnId ?? fallbackTurnId;
  const reviewMessageId = span.kind === TraceSpanKind.Model ? span.messageId : null;
  const usage = span.usage;
  const provenance = servedBy(span.nodes[0] ?? ({ provenance: span.provenance } as never));

  return (
    <div data-testid="trace-span-detail" className="flex flex-col gap-5 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{SPAN_TYPE_TITLE[span.kind]}</span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={rawJsonOpen ? "secondary" : "ghost"}
            size="icon-xs"
            aria-label="Toggle raw span JSON"
            aria-pressed={rawJsonOpen}
            title="Raw JSON"
            onClick={onToggleRawJson}
          >
            <BracesIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Download span JSON"
            title="Download span JSON"
            onClick={() => saveJson(`span-${span.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, span.nodes.length === 1 ? span.nodes[0] : span.nodes)}
          >
            <DownloadIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2.5">
          <SpanKindBadge span={span} size="md" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-lg font-semibold leading-tight">{span.label}</h3>
            {span.subtitle !== span.label ? (
              <p className="truncate text-xs text-muted-foreground">{span.subtitle}</p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {reviewTurnId !== null && reviewTurnId !== "" ? (
            <HumanReviewPanel sessionId={span.sessionId} turnId={reviewTurnId} messageId={reviewMessageId} flagOnly />
          ) : null}
          <Badge variant="secondary">{span.rawKind.replaceAll("_", " ")}</Badge>
          {provenance !== "-" ? <Badge variant="outline">Served by {provenance}</Badge> : null}
          {typeof span.data["stopReason"] === "string" ? <Badge variant="outline">Stop: {span.data["stopReason"]}</Badge> : null}
          {typeof span.data["state"] === "string" ? <Badge variant="outline">{span.data["state"]}</Badge> : null}
        </div>
      </div>

      {rawJsonOpen ? (
        <CodeText title="Raw span record">{JSON.stringify(span.nodes.length === 1 ? span.nodes[0] : span.nodes, null, 2)}</CodeText>
      ) : null}

      <Collapsible defaultOpen className="border-t pt-4">
        <CollapsibleTrigger className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground">
          <span>Metrics</span>
          <ChevronRightIcon className="size-3.5" />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5 sm:grid-cols-2">
            <MetricCell label="Start" value={span.at === "" ? "-" : formatRelative(span.at)} sub={formatTime(span.at)} />
            <MetricCell label="Duration" value={formatDurationPrecise(span.durationMs)} />
            {usage === null ? null : (
              <>
                <MetricCell label="Total tokens" value={formatExactCount(usage.totalTokens)} />
                <MetricCell label="Prompt tokens" value={formatExactCount(usage.promptTokens)} />
                <MetricCell label="Prompt cached tokens" value={formatExactCount(usage.cacheReadTokens)} />
                <MetricCell label="Prompt cache creation tokens" value={formatExactCount(usage.cacheWriteTokens)} />
                <MetricCell label="Completion tokens" value={formatExactCount(usage.completionTokens)} />
              </>
            )}
            <MetricCell label="Estimated cost" value={formatUsd(span.costUsd)} />
            {span.firstTokenMs !== null ? (
              <MetricCell label="Time to first token" value={formatDurationPrecise(span.firstTokenMs)} />
            ) : null}
            {span.slotWaitMs !== null && span.slotWaitMs > 0 ? (
              <MetricCell label="Slot queue wait" value={formatDurationPrecise(span.slotWaitMs)} />
            ) : null}
            {usage !== null && usage.reasoningTokens > 0 ? (
              <MetricCell label="Reasoning tokens" value={formatExactCount(usage.reasoningTokens)} />
            ) : null}
          </dl>
        </CollapsibleContent>
      </Collapsible>

      {span.failure !== null ? (
        <section aria-label="Failure" className="flex flex-col gap-2 border-t pt-4">
          <h4 className="text-xs font-medium text-destructive">Error</h4>
          <CodeText variant="destructive" title="Error">{span.failure}</CodeText>
        </section>
      ) : null}

      {span.text !== "" || span.reasoning !== "" || span.input !== undefined || span.output !== undefined || span.promptDigest !== null ? (
        <section aria-label="Input and output" className="flex flex-col gap-3 border-t pt-4">
          <h4 className="text-xs font-medium text-muted-foreground">Input &amp; Output</h4>
          {span.promptDigest !== null ? <PromptSnapshotBlock sessionId={span.sessionId} digest={span.promptDigest} /> : null}
          {span.input === undefined ? null : <CodeText title="Input">{show(span.input)}</CodeText>}
          {span.reasoning === "" ? null : <CodeText title="Reasoning">{span.reasoning}</CodeText>}
          {span.text === "" ? null : (
            <div className="rounded-md border p-3 text-sm">
              <Markdown>{span.text}</Markdown>
            </div>
          )}
          {span.output === undefined || (typeof span.output === "string" && span.output === span.text) ? null : (
            <CodeText title="Output">{show(span.output)}</CodeText>
          )}
        </section>
      ) : null}

      <HumanReviewPanel sessionId={span.sessionId} turnId={reviewTurnId} messageId={reviewMessageId} />
    </div>
  );
}
