import { useQuery } from "@tanstack/react-query";
import { WireErrorCode } from "@agent-harness/client-sdk";
import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, CircleDotIcon, SplitIcon, WrenchIcon } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { CodeText } from "../../features/code/CodeText";
import { Markdown } from "../../features/markdown/Markdown";
import { buildTree, costOf, failureOf, flatten, foldDeltas, nodesOfTurn, rowOfLine, servedBy } from "../../features/trace/Trace";
import type { TraceNode } from "../../features/trace/Trace";
import { formatTime, formatUsd } from "../../lib/Format";
import { isRefusal, messageOf } from "../../lib/Errors";
import { asDict, asString, show } from "../../lib/Json";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../sessions/paths";

// Screen 9: the trace of one turn. Three views of the same turn: the spans the trace writer stored, the explanation built from the stored
// session (each step with the plugin that served it and its cost), and the lines of the trace itself. Everything that came from a model, a
// tool or a person is shown as text: the answer through Markdown, tool input, output and errors in a Code Block.

const Heading = ({ children }: { children: string }) => <h3 className="mb-2 text-base font-medium">{children}</h3>;

// "Not set up" is a standing condition of the host, so it stays; any other failure is a notice that can be dismissed.
function Unavailable({ error }: { error: unknown }) {
  if ((error as { code?: string }).code === WireErrorCode.TraceNotConfigured) {
    return (
      <Alert variant="destructive">
        <AlertDescription>Tracing is not set up on this host, so there is nothing to show.</AlertDescription>
      </Alert>
    );
  }
  return <ProblemAlert message={messageOf(error)} />;
}

const ICON: Readonly<Record<string, typeof CheckIcon>> = { tool_call: WrenchIcon, tool_result: WrenchIcon, separator: SplitIcon };

/** One step: its line (what, who served it, how long, what it cost), and below it the text, the tool input or output, or the failure. */
function Step({ node, depth }: { node: TraceNode; depth: number }) {
  const data = asDict(node.data);
  const text = asString(data.text);
  const cost = costOf(node);
  const failure = failureOf(node);
  const io = node.kind === "tool_call" ? data.input : node.kind === "tool_result" ? data.output : undefined;
  const hasBody = text !== "" || io !== undefined || failure !== null;
  const Icon = failure === null ? (ICON[node.kind] ?? CircleDotIcon) : AlertCircleIcon;
  const line = (
    <TraceLine status={failure === null ? undefined : "error"}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{node.title}</TraceTitle>
      <TraceDescription>
        {node.kind.replace("_", " ")}, served by {servedBy(node)}
        {node.durationMs === null ? "" : `, ${node.durationMs} ms`}
        {cost === null ? "" : `, ${formatUsd(cost)}`}
      </TraceDescription>
    </TraceLine>
  );
  return (
    <div style={{ marginLeft: `${depth * 1.25}rem` }} data-kind={node.kind}>
      {hasBody ? (
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <div className="flex flex-col gap-2 text-foreground">
              {text === "" ? null : <Markdown>{text}</Markdown>}
              {io === undefined ? null : <CodeText title={node.kind === "tool_call" ? "Input" : "Output"}>{show(io)}</CodeText>}
              {failure === null ? null : <CodeText variant="destructive" title="Error">{failure}</CodeText>}
            </div>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        line
      )}
    </div>
  );
}

export function TraceScreen({ sessionId, turnId }: { sessionId: string; turnId: string }) {
  const client = useClient();
  const spans = useQuery({ queryKey: keys.traces.turn(sessionId, turnId), queryFn: () => client.traces.turn.get({ sessionId, turnId }), retry: false });
  const built = useQuery({ queryKey: keys.traces.session(sessionId), queryFn: () => client.traces.session.build({ sessionId }), retry: false });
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

  const nodes = nodesOfTurn(built.data?.nodes ?? [], turnId);
  const turnNode = nodes.find((node) => node.kind === "turn");
  const rows = foldDeltas((lines.data ?? []).map(rowOfLine));
  const failure = [spans, built, lines].find((query) => query.isError);

  return (
    <div className="trace flex flex-col gap-6">
      <header className="flex flex-wrap items-center gap-3">
        <Link to={pathFor(SESSION_ROUTE, { id: sessionId })} className="text-sm underline underline-offset-4 hover:opacity-80">Back to the chat</Link>
        <h2 className="text-lg font-semibold">Trace of a turn</h2>
        {turnNode === undefined ? null : <span className="text-sm text-muted-foreground">{asString(asDict(turnNode.data).state)}, cost {formatUsd(costOf(turnNode))}</span>}
      </header>
      {failure?.isError && isRefusal(failure.error) ? <p className="text-muted-foreground">You may not read traces.</p> : failure?.isError ? <Unavailable error={failure.error} /> : null}

      <section aria-label="Spans">
        <Heading>Spans</Heading>
        <div className="flex flex-col gap-1 text-sm">
          {spans.data?.spans.map((span) => (
            <p key={span.id} data-span={span.id}>
              Attempt {span.attempt}: {span.eventCount} events, {span.sizeBytes} bytes, {formatTime(span.startedAt)}
              {span.complete ? "" : ", not closed (the turn may still be running)"}
            </p>
          ))}
        </div>
        {spans.isSuccess && spans.data.spans.length === 0 ? <p className="text-muted-foreground">No trace was stored for this turn: it may have run before tracing was set up, or on a host that keeps none.</p> : null}
      </section>

      <section aria-label="Steps">
        <Heading>What happened, and who served it</Heading>
        {built.data !== undefined && built.data.problems.length > 0 ? (
          <Alert className="mb-2">
            <AlertDescription>The trace has {built.data.problems.length} problems.</AlertDescription>
          </Alert>
        ) : null}
        <Trace>
          {flatten(buildTree(nodes)).map(({ node, depth }) => (
            <Step key={node.id} node={node} depth={depth} />
          ))}
        </Trace>
        {built.isSuccess && nodes.length === 0 ? <p className="text-muted-foreground">The stored session has no steps for this turn yet.</p> : null}
      </section>

      <section aria-label="Trace lines">
        <Heading>Trace lines</Heading>
        <Table>
          <TableHeader>
            <TableRow><TableHead>#</TableHead><TableHead>Event</TableHead><TableHead>Detail</TableHead></TableRow>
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
        {lines.isSuccess && rows.length === 0 ? <p className="text-muted-foreground">The trace has no lines.</p> : null}
      </section>
    </div>
  );
}
