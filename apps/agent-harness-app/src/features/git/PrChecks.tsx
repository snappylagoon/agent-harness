import { CheckCircle2Icon, ChevronDownIcon, ChevronRightIcon, CircleDashedIcon, ExternalLinkIcon, SparklesIcon, XCircleIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { Tip } from "../sidebar/Tip";
import { native } from "../../native/Native";
import type { GitPr, GitPrCheck } from "../../client/PullRequests";
import { formatRelative } from "../../lib/Format";
import { checksSummary, failingChecksText, isFailingCheck } from "./PrTabState";

/** A link from the forge is untrusted text: only an http(s) address opens. */
export const openOutside = (url: string): void => {
  if (/^https?:\/\//i.test(url)) void native.openExternal(url).catch(() => undefined);
};

const durationText = (ms: number | undefined): string => {
  if (ms === undefined) return "";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

function CheckIcon({ check }: { readonly check: GitPrCheck }) {
  if (check.status !== "completed") return <CircleDashedIcon aria-hidden className="size-4 shrink-0 text-amber-500" />;
  if (isFailingCheck(check)) return <XCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />;
  return <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-emerald-500" />;
}

const statusWord = (check: GitPrCheck): string => check.status !== "completed" ? "Pending" : isFailingCheck(check) ? "Failing" : "Passing";

/** The red callout above the checks: a count and the `Fix` button that hands the failures to the chat. */
export function FailingChecksCallout({ failing, onFix }: { readonly failing: number; readonly onFix: () => void }) {
  if (failing === 0) return null;
  return (
    <div role="status" data-slot="pr-failing" className="flex shrink-0 items-center gap-2 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive">
      <XCircleIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={failingChecksText(failing)}>{failingChecksText(failing)}</span>
      <Tip label="Ask AI to fix the failing checks">
        <Button type="button" size="xs" variant="outline" className="shrink-0 gap-1" onClick={onFix}><SparklesIcon aria-hidden />Fix</Button>
      </Tip>
    </div>
  );
}

export function PrChecks({ pr, checks, state }: { readonly pr: GitPr; readonly checks: readonly GitPrCheck[]; readonly state: "loading" | "failed" | "ready" }) {
  const [expanded, setExpanded] = useState(true);
  return (
    <section aria-label="Checks" data-slot="pr-checks" className="border-b">
      <Button type="button" variant="ghost" aria-expanded={expanded} className="h-(--chrome-height) w-full justify-start gap-1 rounded-none px-2 text-xs font-medium tracking-wide" onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}CHECKS
        <span className="ml-1 min-w-0 truncate font-normal text-muted-foreground" data-slot="checks-summary">{checksSummary(pr.counts)}</span>
      </Button>
      {!expanded ? null : state === "loading" ? <p role="status" className="px-3 py-2 text-xs text-muted-foreground">Loading checks…</p>
        : state === "failed" ? <p role="alert" className="px-3 py-2 text-xs text-destructive">The checks could not be loaded.</p>
        : checks.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">No checks ran.</p> : (
          <ul aria-label="Check runs">
            {checks.map((check) => (
              <li key={check.id} data-check={check.name} className="flex h-8 items-center gap-2 px-3 text-xs">
                <CheckIcon check={check} /><span className="sr-only">{statusWord(check)}: </span>
                <span className="min-w-0 flex-1 truncate" title={check.name}>{check.name}</span>
                <span className="shrink-0 text-muted-foreground">{durationText(check.durationMs)}</span>
                <span className="shrink-0 text-muted-foreground">{check.completedAt === undefined ? "" : formatRelative(check.completedAt)}</span>
                {check.detailsUrl === undefined ? null : (
                  <Tip label="Open check details">
                    <Button type="button" variant="ghost" size="icon-sm" className="shrink-0" aria-label={`Open ${check.name} details`} onClick={() => openOutside(check.detailsUrl!)}><ExternalLinkIcon aria-hidden /></Button>
                  </Tip>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
