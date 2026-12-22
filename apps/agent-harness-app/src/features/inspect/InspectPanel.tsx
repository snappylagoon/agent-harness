import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { cn } from "cn";
import { WireTurnState, isAgentError } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatShort } from "../../lib/Format";
import { ContextSection } from "./ContextSection";
import { InspectEventKind, InspectSection, dispatchInspect, useInspect } from "./InspectState";
import { OverviewSection } from "./OverviewSection";
import { PromptSection } from "./PromptSection";
import { TraceSection } from "./TraceSection";

export type InspectResult = MethodResult<"sessions.inspect">;

const TABS: readonly { readonly id: InspectSection; readonly label: string }[] = [
  { id: InspectSection.Overview, label: "Overview" },
  { id: InspectSection.Trace, label: "Trace" },
  { id: InspectSection.Prompt, label: "Prompt" },
  { id: InspectSection.Context, label: "Context" },
];

const WITH_TURN: readonly InspectSection[] = [InspectSection.Trace, InspectSection.Prompt, InspectSection.Context];
const POLL_MS = 3000;
const DONE: readonly string[] = [WireTurnState.FinalAnswer, WireTurnState.Exhausted, WireTurnState.Failed, WireTurnState.Canceled, WireTurnState.TimedOut];

/** True while the newest turn has not ended: only then is the answer polled. */
export const turnIsLive = (inspect: InspectResult | undefined): boolean => {
  const newest = inspect?.turns[inspect.turns.length - 1];
  return newest !== undefined && !DONE.includes(newest.state);
};

const REFUSED = "You may not inspect this session: the sessions:read permission is missing.";

export function InspectPanel({ sessionId }: { readonly sessionId: string }) {
  const client = useClient();
  const { section, turnId } = useInspect(sessionId);
  const inspect = useQuery({
    queryKey: keys.sessions.inspect(sessionId, null),
    queryFn: () => client.sessions.inspect({ sessionId }),
    retry: false,
    refetchInterval: (query) => (turnIsLive(query.state.data) ? POLL_MS : false),
  });
  const data = inspect.data;
  const newestFirst = data === undefined ? [] : [...data.turns].reverse();
  const chosen = turnId !== null && newestFirst.some((turn) => turn.id === turnId) ? turnId : (newestFirst[0]?.id ?? null);
  const refused = inspect.isError && isAgentError(inspect.error) && inspect.error.code === AiErrorCode.ForbiddenScope;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-2">
        <div role="tablist" aria-label="Inspect sections" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap">
          {TABS.map(({ id, label }) => (
            <button key={id} type="button" role="tab" id={`inspect-tab-${id}`} aria-selected={section === id} aria-controls={`inspect-panel-${id}`}
              className={cn("app-tab")} onClick={() => dispatchInspect(sessionId, { kind: InspectEventKind.SelectSection, section: id })}>
              {label}
            </button>
          ))}
        </div>
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Refresh" title="Refresh"
          onClick={() => void inspect.refetch()}>
          <RefreshCwIcon aria-hidden className={cn("size-4", inspect.isFetching && "animate-spin")} />
        </Button>
      </div>
      {data !== undefined && WITH_TURN.includes(section) && newestFirst.length > 0 ? (
        <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2 text-sm">
          <label htmlFor="inspect-turn" className="shrink-0 text-muted-foreground">Turn</label>
          <select id="inspect-turn" value={chosen ?? ""} className="h-(--chrome-control-height) min-w-0 flex-1 truncate rounded-md border bg-background px-2"
            onChange={(event) => dispatchInspect(sessionId, { kind: InspectEventKind.SelectTurn, turnId: event.target.value })}>
            {newestFirst.map((turn, index) => (
              <option key={turn.id} value={turn.id}>{`${newestFirst.length - index}. ${turn.startedAt === null ? turn.id : formatShort(turn.startedAt)} (${turn.state})`}</option>
            ))}
          </select>
        </div>
      ) : null}
      {TABS.map(({ id, label }) => section !== id ? null : (
        <div key={id} role="tabpanel" id={`inspect-panel-${id}`} aria-labelledby={`inspect-tab-${id}`} aria-label={label} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {refused ? (
            <p role="alert" className="p-3 text-sm text-muted-foreground">{REFUSED}</p>
          ) : inspect.isError ? (
            <p role="alert" className="p-3 text-sm text-destructive">The session could not be inspected. Select Refresh to try again.</p>
          ) : data === undefined ? (
            <p role="status" className="p-3 text-sm text-muted-foreground">Loading the session...</p>
          ) : data.turns.length === 0 && id !== InspectSection.Overview ? (
            <p className="p-3 text-sm text-muted-foreground">This session has run no turn yet.</p>
          ) : id === InspectSection.Overview ? (
            <OverviewSection inspect={data} />
          ) : id === InspectSection.Trace ? (
            <TraceSection sessionId={sessionId} inspect={data} turnId={chosen} />
          ) : id === InspectSection.Prompt ? (
            <PromptSection sessionId={sessionId} inspect={data} turnId={chosen} />
          ) : (
            <ContextSection sessionId={sessionId} inspect={data} turnId={chosen} />
          )}
        </div>
      ))}
    </div>
  );
}
