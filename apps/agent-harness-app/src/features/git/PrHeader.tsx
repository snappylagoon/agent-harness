import { ChevronDownIcon, ChevronRightIcon, EllipsisIcon, GitMergeIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import type { Dispatch } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

import { Tip } from "../sidebar/Tip";
import type { GitPr, GitPrMergeMethod, GitPrStack, GitPrStackMember } from "../../client/PullRequests";
import { formatRelative } from "../../lib/Format";
import { BranchPhase, MergePhase, PrTabEventKind, canUpdateBranch, mergeGate, mergeMethodLabel } from "./PrTabState";
import type { PrTabEvent, PrTabState } from "./PrTabState";
import { openOutside } from "./PrChecks";
import type { GitIssueRef } from "../../client/Issues";
import { linkedIssueRef } from "../issues/IssueFocusRequest";

const METHODS: readonly GitPrMergeMethod[] = ["merge", "squash", "rebase"];
const copy = (text: string): void => { void navigator.clipboard?.writeText(text).catch(() => undefined); };

/**
 * The stack bar: one row (`Stack #root, i of n · base`) that expands to the list of the stack.
 * The PR tab is bound to the PR of the branch, so a member opens in the browser (`onOpen`), not in the tab.
 * It shows nothing without a stack: a provider without `capabilities.stack` sends null.
 */
export function PrStackBar({ stack, onOpen }: { readonly stack: GitPrStack; readonly onOpen: (member: GitPrStackMember) => void }) {
  const [expanded, setExpanded] = useState(false);
  const base = stack.members[0]?.baseRef ?? "";
  const label = `Stack #${stack.key}, ${stack.position} of ${stack.size} · ${base}`;
  return (
    <div data-slot="pr-stack" className="flex flex-col">
      <button type="button" aria-expanded={expanded} title={label} onClick={() => setExpanded((value) => !value)}
        className="flex h-(--chrome-control-height) min-w-0 items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground">
        <ChevronRightIcon aria-hidden className={`size-3.5 shrink-0 ${expanded ? "rotate-90" : ""}`} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {expanded ? (
        <ul aria-label="Stack" className="flex flex-col">
          {stack.members.map((member) => (
            <li key={member.number}>
              <button type="button" aria-current={member.isCurrent ? "true" : undefined} onClick={() => onOpen(member)}
                className={`flex h-(--chrome-control-height) w-full min-w-0 items-center gap-2 text-left text-xs hover:bg-accent ${member.isCurrent ? "font-medium" : ""}`}>
                <span className="shrink-0 font-mono">#{member.number}</span>
                <span className="min-w-0 flex-1 truncate" title={member.title}>{member.title}</span>
                <Badge variant={member.state === "OPEN" ? "default" : "secondary"}>{member.state}</Badge>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function PrHeader({ pr, stack = null, onOpenStackPr, refreshing, onRefresh, onOpenIssue }: {
  readonly pr: GitPr;
  readonly stack?: GitPrStack | null | undefined;
  readonly onOpenStackPr?: ((member: GitPrStackMember) => void) | undefined;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onOpenIssue: (ref: GitIssueRef) => void;
}) {
  return (
    <header data-slot="pr-header" className="flex shrink-0 flex-col gap-1 border-b px-3 py-2">
      <div className="flex h-(--chrome-control-height) min-w-0 items-center gap-2">
        <span className="font-mono text-sm font-medium">#{pr.number}</span>
        <Badge variant={pr.state === "OPEN" ? "default" : "secondary"} data-slot="pr-state">{pr.state}</Badge>
        <span className="min-w-0 flex-1" />
        <Tip label="Refresh pull request">
          <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Refresh pull request" disabled={refreshing} onClick={onRefresh}><RefreshCwIcon aria-hidden /></Button>
        </Tip>
        <DropdownMenu>
          <Tip label="More pull request actions">
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="More pull request actions" />}><EllipsisIcon aria-hidden /></DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="w-44" aria-label="Pull request actions">
            <DropdownMenuItem onClick={() => openOutside(pr.url)}>Open in browser</DropdownMenuItem>
            <DropdownMenuItem onClick={() => copy(pr.url)}>Copy URL</DropdownMenuItem>
            <DropdownMenuItem onClick={() => copy(pr.headRef)}>Copy branch</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {stack === null ? null : <PrStackBar stack={stack} onOpen={(member) => onOpenStackPr?.(member)} />}
      <h2 className="text-sm font-medium break-words" data-slot="pr-title">{pr.title}</h2>
      <p className="truncate text-xs text-muted-foreground" title={`${pr.headRef} → ${pr.baseRef}`}>{pr.headRef} → {pr.baseRef} · updated {formatRelative(pr.updatedAt)}</p>
      {pr.linkedIssues.length === 0 ? null : (
        <ul aria-label="Linked issues" className="flex flex-wrap gap-1">
          {pr.linkedIssues.map((issue) => (
            <li key={issue.number}><Button type="button" size="xs" variant="outline" aria-label={`Open issue #${issue.number}`} onClick={() => onOpenIssue(linkedIssueRef(issue.number))}>#{issue.number}</Button></li>
          ))}
        </ul>
      )}
    </header>
  );
}

export function PrActions({ pr, state, dispatch, onUpdateBranch, onMerge }: {
  readonly pr: GitPr;
  readonly state: PrTabState;
  readonly dispatch: Dispatch<PrTabEvent>;
  readonly onUpdateBranch: () => void;
  readonly onMerge: () => void;
}) {
  const gate = mergeGate(pr);
  const { branch, merge, method } = state;
  return (
    <div data-slot="pr-actions" className="shrink-0 border-b">
      <div className="flex h-(--chrome-height) items-center gap-2 px-3">
        {canUpdateBranch(pr) ? (
          <Button type="button" size="sm" variant="outline" className="h-(--chrome-control-height)" disabled={branch.phase === BranchPhase.Pending} onClick={onUpdateBranch}>
            {branch.phase === BranchPhase.Pending ? "Updating…" : "Update branch"}
          </Button>
        ) : null}
        <span className="min-w-0 flex-1" />
        <div role="group" aria-label="Merge" className="flex items-center">
          <Button type="button" size="sm" className="h-(--chrome-control-height) gap-1 rounded-r-none" disabled={!gate.available} title={gate.available ? undefined : gate.reason}
            onClick={() => dispatch({ kind: PrTabEventKind.MergeRequested })}><GitMergeIcon aria-hidden />{mergeMethodLabel(method)}</Button>
          <DropdownMenu>
            <Tip label="Choose merge method">
              <DropdownMenuTrigger render={<Button type="button" size="icon" className="size-(--chrome-control-height) rounded-l-none border-l" aria-label="Choose merge method" disabled={!gate.available} />}><ChevronDownIcon aria-hidden /></DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end" aria-label="Merge method">
              {METHODS.map((one) => <DropdownMenuItem key={one} onClick={() => dispatch({ kind: PrTabEventKind.MethodChanged, method: one })}>{mergeMethodLabel(one)}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {gate.available ? null : <p data-slot="merge-reason" className="truncate px-3 pb-1 text-xs text-muted-foreground" title={gate.reason}>{gate.reason}</p>}
      {branch.phase === BranchPhase.Failed ? <p role="alert" className="px-3 pb-1 text-xs text-destructive">{branch.message}</p> : null}
      <AlertDialog open={merge.phase !== MergePhase.Closed} onOpenChange={(next) => { if (!next) dispatch({ kind: PrTabEventKind.MergeDismissed }); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{mergeMethodLabel(method)} #{pr.number}?</AlertDialogTitle>
            <AlertDialogDescription>This merges {pr.headRef} into {pr.baseRef} on the remote. It cannot be undone from here.</AlertDialogDescription>
          </AlertDialogHeader>
          {merge.phase === MergePhase.Failed ? <p role="alert" className="text-sm text-destructive">{merge.message}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={merge.phase === MergePhase.Merging} onClick={(event) => { event.preventDefault(); onMerge(); }}>{merge.phase === MergePhase.Merging ? "Merging…" : mergeMethodLabel(method)}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
