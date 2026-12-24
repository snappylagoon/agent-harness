import { useQueries } from "@tanstack/react-query";
import { AtSignIcon, BotIcon, ExternalLinkIcon, LinkIcon, MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { useLocalization } from "@agent-harness/i18n/react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import type { GitTarget } from "../../client/Git";
import { gitIssuesCommentsQuery } from "../../client/Issues";
import type { GitIssueComment, GitIssueDetail, GitIssueRef, GitIssueSource } from "../../client/Issues";
import { formatRelative } from "../../lib/Format";
import { openOutside } from "../git/PrChecks";
import { Markdown } from "../markdown/Markdown";
import { CommentsFilter } from "./CommentsFilter";
import { LoadPhase, commentCounts, filterComments } from "./IssuesState";
import type { IssueCapabilityFlags, LoadState } from "./IssuesState";
import type { PrFilter } from "../git/PrTabState";

function CommentView({ comment }: { readonly comment: GitIssueComment }) {
  const { engine } = useLocalization();
  return (
    <article data-comment={comment.id} className="border-b px-3 py-2">
      <header className="flex h-6 min-w-0 items-center gap-1.5 text-xs">
        {comment.avatarUrl === undefined ? <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full bg-muted text-[10px] uppercase">{comment.author.slice(0, 1)}</span>
          : <img src={comment.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-4 shrink-0 rounded-full" />}
        <span className="min-w-0 truncate font-medium" title={comment.author}>{comment.author}</span>
        {comment.isBot ? <Badge variant="secondary" data-slot="bot-badge" className="gap-0.5"><BotIcon aria-hidden />{engine.t("app.issues.bot")}</Badge> : null}
        <span className="shrink-0 text-muted-foreground">{formatRelative(comment.createdAt)}</span>
      </header>
      <div className="text-sm break-words [&_*]:max-w-full"><Markdown>{comment.body}</Markdown></div>
    </article>
  );
}

/** The comments of one issue: pages read by cursor, one query per page. The filter applies to every page loaded. */
function IssueComments({ target, repo, issueRef, source, filter, onFilter }: {
  readonly target: GitTarget; readonly repo: string; readonly issueRef: GitIssueRef; readonly source: GitIssueSource | undefined;
  readonly filter: PrFilter; readonly onFilter: (filter: PrFilter) => void;
}) {
  const { engine } = useLocalization();
  const client = useClient();
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const pages = useQueries({ queries: [undefined, ...cursors].map((cursor) => gitIssuesCommentsQuery(client, target, repo, issueRef, source, cursor, { refetchOnWindowFocus: true })) });
  const items = pages.flatMap((one) => one.data?.items ?? []);
  const last = pages[pages.length - 1];
  const more = last?.data?.nextCursor;
  const failed = pages.some((one) => one.isError);
  const loading = pages.some((one) => one.isPending);
  return (
    <section aria-label={engine.t("app.issues.comments")} data-slot="issue-comments">
      <CommentsFilter value={filter} counts={commentCounts(items)} onChange={onFilter} />
      {failed ? <p role="alert" className="px-3 py-2 text-xs text-destructive">{engine.t("app.issues.commentsFailed")}</p> : null}
      {loading ? <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{engine.t("app.issues.commentsLoading")}</p> : null}
      {!loading && !failed && items.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">{engine.t("app.issues.noComments")}</p> : null}
      {filterComments(items, filter).map((one) => <CommentView key={one.id} comment={one} />)}
      {more === undefined ? null : (
        <div className="flex h-(--chrome-height) items-center px-3">
          <Button type="button" size="xs" variant="outline" className="h-(--chrome-control-height)" onClick={() => setCursors([...cursors, more])}>{engine.t("app.issues.loadMore")}</Button>
        </div>
      )}
    </section>
  );
}

export function IssueDetail({ target, repo, issueRef, source, load, issue, flags, commentsFilter, onCommentsFilter, onStartSession, onReference }: {
  readonly target: GitTarget;
  readonly repo: string;
  readonly issueRef: GitIssueRef;
  readonly source: GitIssueSource | undefined;
  readonly load: LoadState<unknown>;
  readonly issue: GitIssueDetail | undefined;
  readonly flags: IssueCapabilityFlags | null;
  readonly commentsFilter: PrFilter;
  readonly onCommentsFilter: (filter: PrFilter) => void;
  /** Open a new session draft from the issue. `null`: there is no project scope, the button is off. */
  readonly onStartSession: ((issue: GitIssueDetail) => void) | null;
  /** Add the `issue:` reference pill to the chat draft. `null`: there is no project scope, the button is off. */
  readonly onReference: ((issue: GitIssueDetail) => void) | null;
}) {
  const { engine } = useLocalization();
  const [copied, setCopied] = useState(false);
  if (load.phase === LoadPhase.Error) return <p role="alert" className="px-3 py-4 text-sm text-destructive">{engine.t("app.issues.detailFailed")} {load.message}</p>;
  if (issue === undefined) return <p role="status" className="px-3 py-4 text-sm text-muted-foreground">{engine.t("app.issues.detailLoading")}</p>;
  const copy = (): void => {
    void navigator.clipboard?.writeText(issue.url).then(() => setCopied(true), () => undefined);
  };
  return (
    <div data-slot="issue-detail" data-issue={issue.ref.key} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col gap-1 px-3 py-2">
        <h2 className="text-sm font-medium break-words">{issue.title} <span className="font-normal text-muted-foreground">{issue.ref.key}</span></h2>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant={issue.state === "open" ? "secondary" : "outline"}>{engine.t(issue.state === "open" ? "app.issues.stateOpen" : "app.issues.stateClosed")}</Badge>
          <span className="min-w-0 truncate" title={issue.author}>{issue.author}</span>
          <span>{formatRelative(issue.updatedAt)}</span>
          <span>{engine.t("app.issues.commentCount", { count: issue.commentCount })}</span>
          {flags?.showMilestone === true && issue.milestone !== undefined ? <span data-slot="issue-milestone">{engine.t("app.issues.milestone", { name: issue.milestone })}</span> : null}
        </div>
        {issue.assignees.length === 0 ? null : <p data-slot="issue-assignees" className="text-xs text-muted-foreground">{engine.t("app.issues.assignedTo", { names: issue.assignees.join(", ") })}</p>}
        {issue.labels.length === 0 ? null : <ul aria-label={engine.t("app.issues.labelsLabel")} className="flex flex-wrap gap-1">{issue.labels.map((one) => <li key={one}><Badge variant="outline">{one}</Badge></li>)}</ul>}
      </div>
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-y px-2">
        <Button type="button" size="xs" variant="outline" className="h-(--chrome-control-height) gap-1" disabled={onStartSession === null} onClick={() => onStartSession?.(issue)}><MessageSquarePlusIcon aria-hidden />{engine.t("app.issues.startSession")}</Button>
        <Button type="button" size="xs" variant="ghost" className="h-(--chrome-control-height) gap-1" disabled={onReference === null} onClick={() => onReference?.(issue)}><AtSignIcon aria-hidden />{engine.t("app.issues.referenceInChat")}</Button>
        <Button type="button" size="xs" variant="ghost" className="h-(--chrome-control-height) gap-1" onClick={() => openOutside(issue.url)}><ExternalLinkIcon aria-hidden />{engine.t("app.issues.openOnProvider")}</Button>
        <Button type="button" size="xs" variant="ghost" className="h-(--chrome-control-height) gap-1" onClick={copy}><LinkIcon aria-hidden />{engine.t("app.issues.copyLink")}</Button>
        {copied ? <span role="status" className="text-xs text-muted-foreground">{engine.t("app.issues.linkCopied")}</span> : null}
      </div>
      <div data-slot="issue-body" className="px-3 py-2 text-sm break-words [&_*]:max-w-full">
        {issue.body.trim() === "" ? <p className="text-muted-foreground">{engine.t("app.issues.noBody")}</p> : <Markdown>{issue.body}</Markdown>}
      </div>
      <IssueComments key={issue.ref.id} target={target} repo={repo} issueRef={issueRef} source={source} filter={commentsFilter} onFilter={onCommentsFilter} />
    </div>
  );
}
