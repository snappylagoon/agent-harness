import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WireErrorCode } from "@agent-harness/client-sdk";
import {
  ArrowLeftIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileTextIcon,
  ListTreeIcon,
  MessageSquareIcon,
  PercentIcon,
  PlusIcon,
  SearchIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useReducer, useState } from "react";
import { cn } from "cn";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { readNewestTurns } from "../../features/sessions/TranscriptReads";
import { keys } from "../../client/Query";
import { CodeText } from "../../features/code/CodeText";
import { Markdown } from "../../features/markdown/Markdown";
import {
  TraceExplorerEventKind,
  TraceExplorerView,
  TraceScopeMode,
  TraceSpanKind,
  buildSpanTree,
  buildTraceSpans,
  flattenVisibleSpans,
  formatDurationSeconds,
  initialExplorerState,
  reduceTraceExplorer,
  timelineBars,
} from "../../features/trace/Explorer";
import type { TraceSpan, VisibleSpanRow } from "../../features/trace/Explorer";
import { SpanDetailPane, SpanKindBadge, SpanRowLabel, SpanTreeRow } from "../../features/trace/SpanDetailPane";
import { costOf, foldDeltas, nodesOfTurn, rowOfLine } from "../../features/trace/Trace";
import { isRefusal, messageOf } from "../../lib/Errors";
import { formatTime, formatUsd } from "../../lib/Format";
import { asDict, asString, isDict, show } from "../../lib/Json";
import { notifyError } from "../../lib/Toast";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../sessions/paths";


function Unavailable({ error }: { readonly error: unknown }) {
  if ((error as { code?: string }).code === WireErrorCode.TraceNotConfigured) {
    return (
      <Alert variant="destructive">
        <AlertDescription>Tracing is not set up on this host, so there is nothing to show.</AlertDescription>
      </Alert>
    );
  }
  return <ProblemAlert message={messageOf(error)} />;
}

const VIEW_TABS: readonly { readonly id: TraceExplorerView; readonly label: string; readonly Icon: typeof ListTreeIcon }[] = [
  { id: TraceExplorerView.Trace, label: "Trace", Icon: ListTreeIcon },
  { id: TraceExplorerView.Timeline, label: "Timeline", Icon: ClockIcon },
  { id: TraceExplorerView.Thread, label: "Thread", Icon: MessageSquareIcon },
  { id: TraceExplorerView.Lines, label: "Trace lines", Icon: FileTextIcon },
];

const TIMELINE_BAR_COLOR: Readonly<Record<TraceSpanKind, string>> = {
  [TraceSpanKind.Session]: "bg-indigo-600 dark:bg-indigo-500",
  [TraceSpanKind.Turn]: "bg-blue-600 dark:bg-blue-500",
  [TraceSpanKind.Model]: "bg-violet-600 dark:bg-violet-500",
  [TraceSpanKind.Tool]: "bg-orange-600 dark:bg-orange-500",
  [TraceSpanKind.Approval]: "bg-amber-600 dark:bg-amber-500",
  [TraceSpanKind.Operation]: "bg-teal-600 dark:bg-teal-500",
  [TraceSpanKind.Summary]: "bg-cyan-600 dark:bg-cyan-500",
  [TraceSpanKind.Hook]: "bg-slate-600 dark:bg-slate-500",
  [TraceSpanKind.Skill]: "bg-emerald-600 dark:bg-emerald-500",
  [TraceSpanKind.Event]: "bg-zinc-600 dark:bg-zinc-500",
};

const RESERVED_SESSION_LABELS = new Set(["model", "reasoning", "council", "issue"]);

function SessionTagsPopover({ sessionId }: { readonly sessionId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [draft, setDraft] = useState("");
  const session = useQuery({
    queryKey: keys.sessions.get(sessionId),
    queryFn: () => client.sessions.get({ sessionId }),
    retry: false,
  });
  const labels = session.data?.session.labels ?? {};
  const userTags = Object.entries(labels).filter(([key]) => !RESERVED_SESSION_LABELS.has(key));

  const update = useMutation({
    mutationFn: (nextLabels: Record<string, string>) => client.sessions.update({ sessionId, labels: nextLabels }),
    onSuccess: async () => {
      setDraft("");
      await queries.invalidateQueries({ queryKey: keys.sessions.get(sessionId) });
      await queries.invalidateQueries({ queryKey: keys.traces.session(sessionId) });
    },
    onError: notifyError,
  });

  const addTag = (): void => {
    const raw = draft.trim();
    if (raw === "") return;
    const eq = raw.indexOf("=");
    const key = (eq >= 0 ? raw.slice(0, eq) : raw).trim().toLowerCase();
    const val = (eq >= 0 ? raw.slice(eq + 1) : "true").trim() || "true";
    if (key === "" || RESERVED_SESSION_LABELS.has(key)) return;
    update.mutate({ ...labels, [key]: val });
  };

  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="h-(--chrome-control-height)" aria-label="Tag" />}>
        <TagIcon aria-hidden data-icon="inline-start" className="size-3.5" />
        <span>Tag</span>
        {userTags.length > 0 ? <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[11px]">{userTags.length}</Badge> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72" aria-label="Session tags">
        <div className="flex flex-col gap-3">
          <div className="text-xs font-medium">Tags on this session</div>
          {userTags.length === 0 ? (
            <p className="text-xs text-muted-foreground">No tags yet. Add `name` or `key=value`.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {userTags.map(([key, value]) => (
                <Badge key={key} variant="outline" className="gap-1">
                  <span>{value === "true" ? key : `${key}=${value}`}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-3.5 p-0"
                    aria-label={`Remove tag ${key}`}
                    onClick={() => {
                      const next = { ...labels };
                      delete next[key];
                      update.mutate(next);
                    }}
                  >
                    <XIcon className="size-2.5" />
                  </Button>
                </Badge>
              ))}
            </div>
          )}
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              addTag();
            }}
          >
            <Input
              aria-label="New tag"
              placeholder="tag or key=value"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button type="submit" size="sm" variant="outline" disabled={update.isPending || draft.trim() === ""}>
              <PlusIcon aria-hidden className="size-3.5" />
            </Button>
          </form>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TurnScoreChip({ sessionId, turnId }: { readonly sessionId: string; readonly turnId: string }) {
  const client = useClient();
  const feedback = useQuery({
    queryKey: ["feedback", sessionId, turnId, ""],
    queryFn: () => client.turns.feedback.get({ sessionId, turnId }),
    enabled: turnId !== "",
    retry: false,
  });
  const mine = feedback.data?.mine ?? null;
  const score = mine?.score ?? null;
  const rating = mine?.rating ?? null;
  const label = score !== null ? `${score}%` : rating === 3 ? "Positive" : rating === 1 ? "Negative" : rating === 2 ? "Neutral" : "Score";
  return (
    <span className="inline-flex h-(--chrome-control-height) items-center gap-1.5 px-2 text-xs text-muted-foreground" aria-label="Review score">
      <PercentIcon aria-hidden className="size-3.5" />
      <span className="tabular-nums">{label}</span>
    </span>
  );
}

function TimelineWaterfall({
  rows,
  selectedId,
  onSelect,
  onToggle,
}: {
  readonly rows: readonly VisibleSpanRow[];
  readonly selectedId: string | null;
  readonly onSelect: (spanId: string) => void;
  readonly onToggle: (spanId: string) => void;
}) {
  const bars = useMemo(() => timelineBars(rows), [rows]);
  return (
    <div role="region" aria-label="Timeline" className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      {rows.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">No spans match.</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {rows.map((row) => {
            const bar = bars.get(row.span.id);
            const selected = row.span.id === selectedId;
            const dur = formatDurationSeconds(row.span.durationMs);
            return (
              <div
                key={row.span.id}
                data-slot="timeline-row"
                data-span-id={row.span.id}
                className={cn(
                  "grid min-h-9 grid-cols-[minmax(10rem,16rem)_minmax(8rem,1fr)] items-center gap-3 rounded-md px-2 text-sm transition-colors",
                  selected ? "bg-muted text-foreground" : "hover:bg-muted/50",
                )}
              >
                <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: `${row.depth * 14}px` }}>
                  <button
                    type="button"
                    onClick={() => onSelect(row.span.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <SpanKindBadge span={row.span} />
                    <SpanRowLabel span={row.span} />
                  </button>
                  {row.hasChildren ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={row.expanded ? `Collapse ${row.span.label}` : `Expand ${row.span.label}`}
                      onClick={() => onToggle(row.span.id)}
                    >
                      <ChevronRightIcon className={cn("size-3.5 transition-transform", row.expanded && "rotate-90")} />
                    </Button>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onSelect(row.span.id)}
                  aria-label={`${row.span.label} timeline bar${dur === null ? "" : ` (${dur})`}`}
                  className="relative flex h-5 w-full cursor-pointer items-center rounded bg-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {bar === undefined ? null : (
                    <span
                      className={cn(
                        "absolute top-1 bottom-1 rounded-sm",
                        row.span.failure !== null ? "bg-destructive" : TIMELINE_BAR_COLOR[row.span.kind],
                      )}
                      style={{ left: `${bar.offsetPct}%`, width: `${bar.widthPct}%` }}
                    />
                  )}
                  {dur === null ? null : (
                    <span className="relative z-10 ml-auto pr-1.5 text-[11px] tabular-nums text-muted-foreground">{dur}</span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ThreadTranscriptView({
  sessionId,
  query,
  spans,
  onSelectSpan,
}: {
  readonly sessionId: string;
  readonly query: string;
  readonly spans: readonly TraceSpan[];
  readonly onSelectSpan: (spanId: string) => void;
}) {
  const client = useClient();
  const transcript = useQuery({
    queryKey: keys.sessions.transcript(sessionId, null),
    queryFn: () => readNewestTurns(client, { sessionId, limit: 100 }),
    retry: false,
  });
  const needle = query.trim().toLowerCase();

  if (transcript.isError) {
    return <div className="p-4"><ProblemAlert message={messageOf(transcript.error)} /></div>;
  }
  if (transcript.data === undefined) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">Loading thread…</p>;
  }

  const items = transcript.data.items;
  return (
    <div role="region" aria-label="Thread" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      {items.length === 0 ? <p className="text-sm text-muted-foreground">No messages in this thread yet.</p> : null}
      {items.map((item) => {
        const turnSpan = spans.find((span) => span.kind === TraceSpanKind.Turn && span.turnId === item.turn.id);
        return (
          <div key={item.turn.id} className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Turn {item.turn.depth}</span>
              <div className="flex items-center gap-2">
                <span>{item.turn.state}</span>
                {turnSpan === undefined ? null : (
                  <Button type="button" variant="ghost" size="xs" onClick={() => onSelectSpan(turnSpan.id)}>
                    Inspect turn span
                  </Button>
                )}
              </div>
            </div>
            {item.messages.map((entry, idx) => {
              const role = entry.message.role;
              const parts = entry.message.content ?? [];
              const textParts = parts
                .filter((part): part is Extract<(typeof parts)[number], { readonly kind: "text" }> => part.kind === "text")
                .map((part) => part.text)
                .join("\n");
              const toolUses = parts.filter((part) => part.kind === "tool_use");
              const toolResults = parts.filter((part) => part.kind === "tool_result");
              const combined = `${role} ${textParts} ${JSON.stringify(toolUses)} ${JSON.stringify(toolResults)}`.toLowerCase();
              if (needle !== "" && !combined.includes(needle)) return null;
              return (
                <div key={entry.id ?? `${item.turn.id}-${idx}`} className="flex flex-col gap-1.5 rounded-md bg-muted/40 p-2.5 text-sm">
                  <div className="flex items-center gap-2 text-xs font-medium capitalize text-muted-foreground">
                    <span>{role}</span>
                  </div>
                  {textParts === "" ? null : <Markdown>{textParts}</Markdown>}
                  {toolUses.map((use, uIdx) => {
                    const record = asDict(use);
                    return (
                      <CodeText key={uIdx} title={`Tool call: ${asString(record["name"])}`}>
                        {show(record["input"])}
                      </CodeText>
                    );
                  })}
                  {toolResults.map((res, rIdx) => {
                    const record = asDict(res);
                    const content = record["content"];
                    const output = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (isDict(c) ? asString(c["text"]) : show(c))).join("\n") : show(content);
                    return (
                      <CodeText key={rIdx} variant={record["isError"] === true ? "destructive" : "default"} title="Tool result">
                        {output}
                      </CodeText>
                    );
                  })}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function TraceScreen({ sessionId, turnId }: { sessionId: string; turnId: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(reduceTraceExplorer, `turn:${turnId}`, initialExplorerState);
  const [findOpen, setFindOpen] = useState(false);

  const spansQuery = useQuery({
    queryKey: keys.traces.turn(sessionId, turnId),
    queryFn: () => client.traces.turn.get({ sessionId, turnId }),
    retry: false,
  });
  const built = useQuery({
    queryKey: keys.traces.session(sessionId),
    queryFn: () => client.traces.session.build({ sessionId }),
    retry: false,
  });
  const lines = useQuery({
    queryKey: keys.traces.lines(sessionId, turnId),
    queryFn: async () => {
      const rows: unknown[] = [];
      for await (const line of client.traces.turn.read({ sessionId, turnId })) {
        rows.push(line);
      }
      return rows;
    },
    retry: false,
  });

  const scopedNodes = useMemo(() => {
    const all = built.data?.nodes ?? [];
    return state.scope === TraceScopeMode.Turn ? nodesOfTurn(all, turnId) : all;
  }, [built.data?.nodes, state.scope, turnId]);

  const allSpans = useMemo(() => buildTraceSpans(scopedNodes), [scopedNodes]);
  const spanTree = useMemo(() => buildSpanTree(allSpans), [allSpans]);
  const visibleRows = useMemo(
    () => flattenVisibleSpans(spanTree, state.collapsedIds, state.query),
    [spanTree, state.collapsedIds, state.query],
  );

  const turnNode = useMemo(
    () => (built.data?.nodes ?? []).find((node) => node.kind === "turn" && node.turnId === turnId),
    [built.data?.nodes, turnId],
  );

  const selectedSpan = useMemo((): TraceSpan | null => {
    if (allSpans.length === 0) return null;
    if (state.selectedSpanId !== null) {
      const exact = allSpans.find((span) => span.id === state.selectedSpanId);
      if (exact !== undefined) return exact;
    }
    return (
      allSpans.find((span) => span.kind === TraceSpanKind.Turn && span.turnId === turnId) ??
      allSpans.find((span) => span.kind === TraceSpanKind.Session) ??
      allSpans[0] ??
      null
    );
  }, [allSpans, state.selectedSpanId, turnId]);

  const rows = useMemo(() => {
    const folded = foldDeltas((lines.data ?? []).map(rowOfLine));
    const needle = state.query.trim().toLowerCase();
    return needle === ""
      ? folded
      : folded.filter((row) => row.kind.toLowerCase().includes(needle) || row.detail.toLowerCase().includes(needle));
  }, [lines.data, state.query]);

  const failure = [spansQuery, built, lines].find((query) => query.isError);
  const collapsibleIds = useMemo(
    () => allSpans.filter((span) => allSpans.some((other) => other.parentId === span.id)).map((span) => span.id),
    [allSpans],
  );
  const allCollapsed = collapsibleIds.length > 0 && collapsibleIds.every((id) => state.collapsedIds.has(id));

  return (
    <div className="trace flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Top chrome toolbar */}
      <header className="flex h-(--chrome-height) shrink-0 items-center justify-between gap-2 border-b px-3">
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto whitespace-nowrap">
          <Link
            to={pathFor(SESSION_ROUTE, { id: sessionId })}
            className="inline-flex h-(--chrome-control-height) shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden className="size-3.5" />
            <span>Back to the chat</span>
          </Link>

          <div role="tablist" aria-label="Trace views" className="app-tabs">
            {VIEW_TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={state.view === id}
                className="app-tab"
                onClick={() => dispatch({ kind: TraceExplorerEventKind.SetView, view: id })}
              >
                <Icon aria-hidden className="size-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {turnNode === undefined ? null : (
            <span className="hidden truncate text-xs text-muted-foreground lg:inline">
              {asString(asDict(turnNode.data)["state"])}, cost {formatUsd(costOf(turnNode))}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <SessionTagsPopover sessionId={sessionId} />
          <TurnScoreChip sessionId={sessionId} turnId={turnId} />
          {findOpen || state.query !== "" ? (
            <div className="flex h-(--chrome-control-height) items-center gap-1">
              <Input
                type="search"
                aria-label="Find in trace"
                placeholder="Find spans…"
                value={state.query}
                className="h-(--chrome-control-height) w-40 text-xs sm:w-52"
                onChange={(event) => dispatch({ kind: TraceExplorerEventKind.SetQuery, query: event.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Close find"
                onClick={() => {
                  dispatch({ kind: TraceExplorerEventKind.SetQuery, query: "" });
                  setFindOpen(false);
                }}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-(--chrome-control-height)"
              aria-label="Find"
              onClick={() => setFindOpen(true)}
            >
              <SearchIcon aria-hidden data-icon="inline-start" className="size-3.5" />
              <span>Find</span>
            </Button>
          )}
        </div>
      </header>

      {failure?.isError ? (
        <div className="border-b p-3">
          {isRefusal(failure.error) ? (
            <p className="text-sm text-muted-foreground">You may not read traces.</p>
          ) : (
            <Unavailable error={failure.error} />
          )}
        </div>
      ) : null}

      {built.data !== undefined && built.data.problems.length > 0 ? (
        <div className="border-b px-3 py-2">
          <Alert>
            <AlertDescription>The trace has {built.data.problems.length} problems.</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {/* Main content area */}
      {state.view === TraceExplorerView.Lines ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
          <section aria-label="Spans" className="flex flex-col gap-1 text-xs text-muted-foreground">
            {spansQuery.data?.spans.map((span) => (
              <p key={span.id} data-span={span.id}>
                Attempt {span.attempt}: {span.eventCount} events, {span.sizeBytes} bytes, {formatTime(span.startedAt)}
                {span.complete ? "" : ", not closed (the turn may still be running)"}
              </p>
            ))}
            {spansQuery.isSuccess && spansQuery.data.spans.length === 0 ? (
              <p>No trace was stored for this turn: it may have run before tracing was set up, or on a host that keeps none.</p>
            ) : null}
          </section>

          <section aria-label="Trace lines">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={`${row.seq ?? "x"}-${index}`}>
                    <TableCell>{row.seq ?? ""}</TableCell>
                    <TableCell><code className="font-mono text-xs">{row.kind}</code></TableCell>
                    <TableCell className="whitespace-normal">
                      {row.detail === "" ? null : row.chunks > 1 ? (
                        <Collapsible>
                          <CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                            <ChevronRightIcon className="size-4" />
                            <Badge variant="secondary">{row.chunks} chunks</Badge>
                          </CollapsibleTrigger>
                          <CollapsibleContent>
                            <CodeText>{row.detail}</CodeText>
                          </CollapsibleContent>
                        </Collapsible>
                      ) : (
                        <CodeText>{row.detail}</CodeText>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {lines.isSuccess && rows.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">The trace has no lines.</p> : null}
          </section>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y overflow-hidden md:grid-cols-[minmax(17rem,25rem)_minmax(0,1fr)] md:divide-x md:divide-y-0">
          {/* Left pane: Trace tree / Timeline / Thread */}
          <section aria-label="Steps" className="flex min-h-0 flex-col overflow-hidden">
            <div className="flex h-(--chrome-height) shrink-0 items-center justify-between gap-2 border-b px-3">
              <span className="text-xs font-medium text-foreground">
                {state.view === TraceExplorerView.Timeline ? "Timeline" : state.view === TraceExplorerView.Thread ? "Thread" : "Trace tree"}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={state.scope === TraceScopeMode.Session ? "Scope: full session" : "Scope: single turn"}
                  onClick={() =>
                    dispatch({
                      kind: TraceExplorerEventKind.SetScope,
                      scope: state.scope === TraceScopeMode.Session ? TraceScopeMode.Turn : TraceScopeMode.Session,
                    })
                  }
                >
                  {state.scope === TraceScopeMode.Session ? "All turns" : "This turn"}
                </Button>
                {state.view === TraceExplorerView.Thread ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={allCollapsed ? "Expand all spans" : "Collapse all spans"}
                    title={allCollapsed ? "Expand all" : "Collapse all"}
                    onClick={() =>
                      dispatch(
                        allCollapsed
                          ? { kind: TraceExplorerEventKind.ExpandAll }
                          : { kind: TraceExplorerEventKind.CollapseAll, ids: collapsibleIds },
                      )
                    }
                  >
                    {allCollapsed ? <ChevronsUpDownIcon className="size-3.5" /> : <ChevronsDownUpIcon className="size-3.5" />}
                  </Button>
                )}
              </div>
            </div>

            {state.view === TraceExplorerView.Timeline ? (
              <TimelineWaterfall
                rows={visibleRows}
                selectedId={selectedSpan?.id ?? null}
                onSelect={(spanId) => dispatch({ kind: TraceExplorerEventKind.SelectSpan, spanId })}
                onToggle={(spanId) => dispatch({ kind: TraceExplorerEventKind.ToggleCollapse, spanId })}
              />
            ) : state.view === TraceExplorerView.Thread ? (
              <ThreadTranscriptView
                sessionId={sessionId}
                query={state.query}
                spans={allSpans}
                onSelectSpan={(spanId) => dispatch({ kind: TraceExplorerEventKind.SelectSpan, spanId })}
              />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto p-2" data-testid="trace-tree">
                {visibleRows.map((row) => (
                  <SpanTreeRow
                    key={row.span.id}
                    row={row}
                    selected={selectedSpan?.id === row.span.id}
                    onSelect={() => dispatch({ kind: TraceExplorerEventKind.SelectSpan, spanId: row.span.id })}
                    onToggle={() => dispatch({ kind: TraceExplorerEventKind.ToggleCollapse, spanId: row.span.id })}
                  />
                ))}
                {built.isSuccess && visibleRows.length === 0 ? (
                  <p className="p-2 text-sm text-muted-foreground">
                    {state.query !== "" ? "No spans match your search." : "The stored session has no steps for this turn yet."}
                  </p>
                ) : null}
              </div>
            )}
          </section>

          {/* Right pane: Selected span detail */}
          <section aria-label="Span detail" className="flex min-h-0 flex-col overflow-auto">
            {selectedSpan === null ? (
              <div className="p-5 text-sm text-muted-foreground">
                {built.isPending ? "Loading trace…" : "Select a span in the trace tree to inspect its metrics, input, output and human review."}
              </div>
            ) : (
              <SpanDetailPane
                span={selectedSpan}
                fallbackTurnId={turnId}
                rawJsonOpen={state.rawJsonOpen}
                onToggleRawJson={() => dispatch({ kind: TraceExplorerEventKind.ToggleRawJson })}
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}
