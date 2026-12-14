import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, EllipsisIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { TurnView } from "../../feed/TurnView";
import { formatCacheHit, formatTokens, formatUsd } from "../../lib/Format";
import { notifyError } from "../../lib/Toast";
import { useCopied } from "../../lib/UseCopied";
import { Link } from "../../router/Router";
import { Tip } from "../sidebar/Tip";
import { badgeOf } from "../../feed/TurnStage";
import { contextUsage } from "./Adapter";
import { UiSlot } from "../../slots/Slots";
import type { Cycle } from "./Versions";
import { TurnSection } from "./TurnSections";

// The always-visible actions under a message: one icon Button each (a Tooltip below it names it, an aria-label too), Copy, the rating, and the
// cycle through versions. TurnCard wraps the row in a `TooltipGroup` (neighbours' tooltips open at once) and decides which message gets which.

export function MessageAction({ label, icon, disabled = false, pressed, onClick }: { label: string; icon: ReactElement; disabled?: boolean; pressed?: boolean; onClick: () => void }) {
  return (
    <Tip label={label} side="bottom">
      <Button variant="ghost" size="icon-xs" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
        {icon}
      </Button>
    </Tip>
  );
}

/** Copies `text` (the markdown source of what the message shows) to the clipboard; the icon is a tick for a moment (announced as "Copied"). */
export function CopyAction({ text }: { text: string }) {
  const { copied, copy } = useCopied();
  return (
    <>
      <MessageAction label={copied ? "Copied" : "Copy"} icon={copied ? <CheckIcon /> : <CopyIcon />} onClick={() => void copy(text)} />
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}

/** What the options of a message say when the engine did not record the model of the turn. */
export const MODEL_NOT_RECORDED = "Model not recorded";

/** The trace of a turn as JSON lines (what `traces.turn.read` streams), one `{ v, c, e }` per line. */
export async function traceFileText(lines: AsyncIterable<unknown>): Promise<string> {
  let text = "";
  for await (const line of lines) {
    text += `${JSON.stringify(line)}\n`;
  }
  return text;
}

function saveFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The options of a message, the same for both messages of a turn (the turn is the unit): the model that answered, the state, the tokens
 * and cost, and the trace (open it, copy the turn id, download the lines). A Popover from an ellipsis button.
 */
export function OptionsAction({ view, sessionId, traceTo, contextWindow, sessionType = null }: { view: TurnView; sessionId: string; traceTo: string | null; contextWindow: number | null; sessionType?: string | null }) {
  const client = useClient();
  const usage = view.usage;
  const [open, setOpen] = useState(false);
  const calls = useQuery({ queryKey: keys.usage.calls(sessionId, view.turnId), queryFn: () => client.turns.calls({ sessionId, turnId: view.turnId }), enabled: open });
  const context = usage === null ? null : contextUsage(usage, contextWindow);
  const download = async (): Promise<void> => {
    try {
      saveFile(`trace-${view.turnId}.ndjson`, await traceFileText(client.traces.turn.read({ sessionId, turnId: view.turnId })));
    } catch (error) {
      notifyError(error);
    }
  };
  const { copied, copy } = useCopied();
  const turnContext = { sessionId, turnId: view.turnId, turnState: view.state, sessionType, route: "chat" };
  const rows: readonly (readonly [string, string])[] = [
    ["Model", view.model ?? MODEL_NOT_RECORDED],
    ["State", badgeOf(view.state).label],
    ["Input tokens", usage === null ? "-" : String(usage.inputTokens)],
    ["Output tokens", usage === null ? "-" : String(usage.outputTokens)],
    ["Tokens used (input + output)", context === null ? "-" : String(context.tokens)],
    ["Cache hit", (usage === null ? null : formatCacheHit(usage)) ?? "-"],
    ...(context?.percent == null ? [] : ([["Context used", `${context.percent}% of ${context.window}`]] as const)),
    ...(usage?.costUsd == null ? [] : ([["Cost", formatUsd(usage.costUsd)]] as const)),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Message options" />}>
        <EllipsisIcon />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72" aria-label="Message options" data-turn-options={view.turnId}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          {rows.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {calls.data === undefined || calls.data.items.length === 0 ? null : (
          <div className="flex flex-col gap-1 border-t pt-2 text-xs">
            <span className="font-medium">Model calls ({calls.data.items.length})</span>
            <ul aria-label="Model calls" className="flex flex-col gap-0.5">
              {calls.data.items.map((call) => (
                <li key={call.messageId} data-call={call.messageId} className="grid grid-cols-[1fr_auto_auto] gap-x-3">
                  <span className="min-w-0 truncate">
                    {call.purpose} {call.step}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {call.context === null ? "" : `${call.context.reported ? "" : "~"}${formatTokens(call.context.requestTokens)} context, `}
                    {formatTokens(call.inputTokens)} in, {formatTokens(call.outputTokens)} out
                    {formatCacheHit(call) === null ? "" : `, ${formatCacheHit(call)} cached`}
                  </span>
                  <span className="w-16 text-right tabular-nums text-muted-foreground">{call.priced ? formatUsd(call.costUsd) : "unpriced"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <TurnSection slot={UiSlot.TurnPanel} heading="More" ctx={turnContext} />
        <TurnSection slot={UiSlot.TurnHistory} heading="History" ctx={turnContext} />
        <div className="flex flex-col items-start gap-0.5 border-t pt-2 text-xs">
          <span className="px-2 font-medium">Trace</span>
          {traceTo === null ? null : (
            <Button variant="ghost" size="xs" role="link" nativeButton={false} render={<Link to={traceTo} />}>
              <ArrowUpRightIcon data-icon="inline-start" />
              Open trace
            </Button>
          )}
          <Button type="button" variant="ghost" size="xs" onClick={() => void copy(view.turnId)}>
            {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
            {copied ? "Copied" : "Copy turn id"}
            <span aria-live="polite" className="sr-only">
              {copied ? "Copied" : ""}
            </span>
          </Button>
          {traceTo === null ? null : (
            <Button type="button" variant="ghost" size="xs" onClick={() => void download()}>
              <DownloadIcon data-icon="inline-start" />
              Download trace (JSON lines)
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const GOOD = 3;
const BAD = 1;

/** Thumbs up and down on an assistant message: shows the caller's rating, and pressing the current one clears it. */
export function FeedbackActions({ sessionId, turnId, messageId, enabled = true }: { sessionId: string; turnId: string; messageId: string; enabled?: boolean }) {
  const client = useClient();
  const queries = useQueryClient();
  const key = ["feedback", sessionId, turnId, messageId] as const;
  // `enabled` false: the card is far off screen, and the rating is read when it comes near (one call each, so a long thread does not ask for every turn at once)
  const mine = useQuery({ queryKey: key, queryFn: () => client.turns.feedback.get({ sessionId, turnId, messageId }), enabled });
  const rate = useMutation({
    mutationFn: async (rating: 1 | 3 | null): Promise<void> => {
      if (rating === null) {
        await client.turns.feedback.remove({ sessionId, turnId, messageId, surface: "web" });
      } else {
        await client.turns.feedback.rate({ sessionId, turnId, messageId, rating, surface: "web" });
      }
    },
    onSuccess: () => queries.invalidateQueries({ queryKey: key }),
    onError: notifyError,
  });
  const current = mine.data?.myRating ?? null;
  const press = (rating: 1 | 3): void => rate.mutate(current === rating ? null : rating);
  return (
    <>
      <MessageAction label="Good answer" icon={<ThumbsUpIcon />} pressed={current === GOOD} disabled={rate.isPending} onClick={() => press(GOOD)} />
      <MessageAction label="Bad answer" icon={<ThumbsDownIcon />} pressed={current === BAD} disabled={rate.isPending} onClick={() => press(BAD)} />
    </>
  );
}

/** "2 / 3" with the buttons that show the version before and after (the conversation from there on follows the version shown). */
export function VersionCycle({ label, cycle, onShow }: { label: string; cycle: Cycle; onShow: (timelineId: string) => void }) {
  return (
    <div role="group" aria-label={`${label}, version ${cycle.index} of ${cycle.count}`} className="flex items-center gap-0.5" data-versions={cycle.count}>
      <MessageAction label={`Previous ${label.toLowerCase()}`} icon={<ChevronLeftIcon />} disabled={cycle.previous === null} onClick={() => cycle.previous !== null && onShow(cycle.previous)} />
      <span className="min-w-8 text-center text-xs tabular-nums text-muted-foreground" aria-hidden="true">
        {cycle.index} / {cycle.count}
      </span>
      <MessageAction label={`Next ${label.toLowerCase()}`} icon={<ChevronRightIcon />} disabled={cycle.next === null} onClick={() => cycle.next !== null && onShow(cycle.next)} />
    </div>
  );
}
