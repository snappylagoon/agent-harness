import { MessageSquareIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { useLocalization } from "@agent-harness/i18n/react";

import { Badge } from "@/components/ui/badge";

import type { GitIssue, GitIssueRef } from "../../client/Issues";
import { formatRelative } from "../../lib/Format";

/** One row is one chrome row: nothing wraps, every text truncates. */
function IssueRow({ issue, selected, onSelect }: { readonly issue: GitIssue; readonly selected: boolean; readonly onSelect: (ref: GitIssueRef) => void }) {
  const { engine } = useLocalization();
  const open = issue.state === "open";
  const pick = (): void => onSelect(issue.ref);
  const onKey = (event: KeyboardEvent<HTMLLIElement>): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      pick();
    }
  };
  return (
    <li role="option" aria-selected={selected} tabIndex={0} data-issue={issue.ref.key} data-state={issue.state} onClick={pick} onKeyDown={onKey}
      className="flex h-(--chrome-height) min-w-0 cursor-pointer items-center gap-2 overflow-hidden border-b px-3 text-sm whitespace-nowrap outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-muted">
      <Badge variant={open ? "secondary" : "outline"} data-slot="issue-state">{engine.t(open ? "app.issues.stateOpen" : "app.issues.stateClosed")}</Badge>
      <span className="shrink-0 text-xs text-muted-foreground">{issue.ref.key}</span>
      <span className="min-w-0 flex-1 truncate" title={issue.title}>{issue.title}</span>
      {issue.labels.length === 0 ? null : (
        <span data-slot="issue-labels" className="flex min-w-0 max-w-[30%] shrink gap-1 overflow-hidden">
          {issue.labels.map((label) => <Badge key={label} variant="outline" className="max-w-full truncate">{label}</Badge>)}
        </span>
      )}
      {issue.assignees[0] === undefined ? null : <span data-slot="issue-assignee" className="max-w-20 shrink-0 truncate text-xs text-muted-foreground" title={issue.assignees.join(", ")}>{issue.assignees[0]}</span>}
      <span data-slot="issue-comments" className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground" title={engine.t("app.issues.commentCount", { count: issue.commentCount })}>
        <MessageSquareIcon aria-hidden className="size-3" />{issue.commentCount}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(issue.updatedAt)}</span>
    </li>
  );
}

export function IssuesList({ items, selectedId, onSelect }: {
  readonly items: readonly GitIssue[];
  readonly selectedId: string | null;
  readonly onSelect: (ref: GitIssueRef) => void;
}) {
  const { engine } = useLocalization();
  return (
    <ul role="listbox" aria-label={engine.t("app.issues.listLabel")} className="min-h-0 flex-1 overflow-y-auto">
      {items.map((issue) => <IssueRow key={issue.ref.id} issue={issue} selected={issue.ref.id === selectedId} onSelect={onSelect} />)}
    </ul>
  );
}
