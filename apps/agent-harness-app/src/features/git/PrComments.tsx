import { BotIcon, ChevronDownIcon, ChevronRightIcon, CornerDownRightIcon, PlusIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import type { Dispatch } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import type { GitPrComment, GitPrThread } from "../../client/PullRequests";
import { formatRelative } from "../../lib/Format";
import { Markdown } from "../markdown/Markdown";
import {
  ComposerPhase, PrFilter, PrTabEventKind, ReplyPhase, filterCount, filterLabel, groupThreads, replyDraft, threadsOfFilter,
} from "./PrTabState";
import type { PrTabEvent, PrTabState } from "./PrTabState";

const FILTERS: readonly PrFilter[] = [PrFilter.All, PrFilter.Humans, PrFilter.Bots];

export type CommentActions = {
  readonly onOpenFile: (path: string, line: number | undefined) => void;
  readonly onSummarize: () => void;
  readonly onAddress: (thread: GitPrThread) => void;
  readonly onResolve: (thread: GitPrThread) => void;
  readonly onSendComment: (body: string) => void;
  readonly onSendReply: (thread: GitPrThread, body: string) => void;
};

function CommentView({ comment, nested }: { readonly comment: GitPrComment; readonly nested: boolean }) {
  return (
    <article data-comment={comment.id} className={nested ? "ml-4 border-l pl-2" : ""}>
      <header className="flex h-6 min-w-0 items-center gap-1.5 text-xs">
        {comment.avatarUrl === undefined ? <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full bg-muted text-[10px] uppercase">{comment.author.slice(0, 1)}</span>
          : <img src={comment.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-4 shrink-0 rounded-full" />}
        <span className="min-w-0 truncate font-medium" title={comment.author}>{comment.author}</span>
        {comment.isBot ? <Badge variant="secondary" data-slot="bot-badge" className="gap-0.5"><BotIcon aria-hidden />BOT</Badge> : null}
        <span className="shrink-0 text-muted-foreground">{formatRelative(comment.createdAt)}</span>
      </header>
      <div className="text-sm break-words [&_*]:max-w-full"><Markdown>{comment.body}</Markdown></div>
      {comment.reactions.length === 0 ? null : (
        <ul aria-label="Reactions" className="flex gap-1 text-xs text-muted-foreground">
          {comment.reactions.map((one) => <li key={one.content}><Badge variant="outline">{one.content} {one.count}</Badge></li>)}
        </ul>
      )}
    </article>
  );
}

function ThreadView({ thread, state, dispatch, actions, busy }: {
  readonly thread: GitPrThread; readonly state: PrTabState; readonly dispatch: Dispatch<PrTabEvent>; readonly actions: CommentActions; readonly busy: boolean;
}) {
  const { reply } = state;
  const replying = reply.phase !== ReplyPhase.None && reply.threadId === thread.id;
  const draft = replyDraft(state, thread.id);
  const [root, ...rest] = thread.comments;
  const review = thread.kind === "review";
  return (
    <li data-thread={thread.id} data-resolved={thread.isResolved ? "true" : undefined} className="flex flex-col gap-1 border-b px-3 py-2">
      {thread.path === undefined ? null : (
        <button type="button" data-slot="file-badge" className="w-fit max-w-full truncate rounded bg-muted px-1.5 font-mono text-xs hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring"
          title={`Open ${thread.path}`} onClick={() => actions.onOpenFile(thread.path!, thread.line)}>
          {thread.path}{thread.line === undefined ? "" : `:${thread.line}`}
        </button>
      )}
      {thread.isOutdated ? <Badge variant="outline" className="w-fit">Outdated</Badge> : null}
      {root === undefined ? null : <CommentView comment={root} nested={false} />}
      {rest.map((one) => <CommentView key={one.id} comment={one} nested />)}
      <div className="flex flex-wrap items-center gap-1">
        <Button type="button" size="xs" variant="ghost" className="gap-1" aria-label={`Reply to ${spotName(thread)}`} onClick={() => dispatch({ kind: PrTabEventKind.ReplyOpened, threadId: thread.id })}><CornerDownRightIcon aria-hidden />Reply</Button>
        {review ? <Button type="button" size="xs" variant="ghost" disabled={busy} aria-label={`${thread.isResolved ? "Unresolve" : "Resolve"} ${spotName(thread)}`} onClick={() => actions.onResolve(thread)}>{thread.isResolved ? "Unresolve" : "Resolve"}</Button> : null}
        {thread.isResolved ? null : <Button type="button" size="xs" variant="ghost" className="gap-1" aria-label={`Address ${spotName(thread)} with AI`} onClick={() => actions.onAddress(thread)}><SparklesIcon aria-hidden />Address with AI</Button>}
      </div>
      {!replying ? null : (
        <div className="flex flex-col gap-1">
          <Textarea aria-label={`Reply to ${spotName(thread)}`} rows={2} value={draft} disabled={reply.phase === ReplyPhase.Sending} onChange={(event) => dispatch({ kind: PrTabEventKind.ReplyChanged, threadId: thread.id, draft: event.target.value })} />
          {reply.phase === ReplyPhase.Failed ? <p role="alert" className="text-xs text-destructive">{reply.message}</p> : null}
          <div className="flex gap-1">
            <Button type="button" size="xs" disabled={draft.trim() === "" || reply.phase === ReplyPhase.Sending} onClick={() => actions.onSendReply(thread, draft.trim())}>{reply.phase === ReplyPhase.Sending ? "Sending…" : "Send reply"}</Button>
            <Button type="button" size="xs" variant="ghost" disabled={reply.phase === ReplyPhase.Sending} onClick={() => dispatch({ kind: PrTabEventKind.ReplyClosed })}>Cancel</Button>
          </div>
        </div>
      )}
    </li>
  );
}

const spotName = (thread: GitPrThread): string => thread.path === undefined ? "conversation" : `${thread.path}${thread.line === undefined ? "" : `:${thread.line}`}`;

export function PrComments({ threads, load, state, dispatch, actions, busy }: {
  readonly threads: readonly GitPrThread[];
  readonly load: "loading" | "failed" | "ready";
  readonly state: PrTabState;
  readonly dispatch: Dispatch<PrTabEvent>;
  readonly actions: CommentActions;
  readonly busy: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const { composer } = state;
  const groups = groupThreads(threadsOfFilter(threads, state.filter));
  const group = (label: string, list: readonly GitPrThread[]) => list.length === 0 ? null : (
    <section key={label} aria-label={label} data-group={label}>
      <h3 className="px-3 pt-2 text-[11px] font-medium tracking-wide text-muted-foreground">{label} <span data-slot="group-count">{list.length}</span></h3>
      <ul aria-label={`${label} threads`}>
        {list.map((thread) => <ThreadView key={thread.id} thread={thread} state={state} dispatch={dispatch} actions={actions} busy={busy} />)}
      </ul>
    </section>
  );
  return (
    <section aria-label="Comments" data-slot="pr-comments">
      <div className="flex h-(--chrome-height) items-center gap-1 pr-1">
        <Button type="button" variant="ghost" aria-expanded={expanded} className="h-(--chrome-height) min-w-0 flex-1 justify-start gap-1 rounded-none px-2 text-xs font-medium tracking-wide" onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}COMMENTS <span data-slot="comments-count">{filterCount(threads, PrFilter.All)}</span>
        </Button>
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Summarize comments with AI" onClick={actions.onSummarize}><SparklesIcon aria-hidden /></Button>
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="New comment" onClick={() => dispatch({ kind: PrTabEventKind.ComposerOpened })}><PlusIcon aria-hidden /></Button>
      </div>
      {!expanded ? null : (
        <>
          {composer.phase === ComposerPhase.Closed ? null : (
            <div className="flex flex-col gap-1 border-b px-3 pb-2">
              <Textarea aria-label="New comment" rows={3} value={composer.draft} disabled={composer.phase === ComposerPhase.Sending} onChange={(event) => dispatch({ kind: PrTabEventKind.ComposerChanged, draft: event.target.value })} />
              {composer.phase === ComposerPhase.Failed ? <p role="alert" className="text-xs text-destructive">{composer.message}</p> : null}
              <div className="flex gap-1">
                <Button type="button" size="xs" disabled={composer.draft.trim() === "" || composer.phase === ComposerPhase.Sending} onClick={() => actions.onSendComment(composer.draft.trim())}>{composer.phase === ComposerPhase.Sending ? "Sending…" : "Comment"}</Button>
                <Button type="button" size="xs" variant="ghost" disabled={composer.phase === ComposerPhase.Sending} onClick={() => dispatch({ kind: PrTabEventKind.ComposerClosed })}>Cancel</Button>
              </div>
            </div>
          )}
          <div role="group" aria-label="Comment filter" className="flex h-(--chrome-height) items-center gap-1 px-2">
            {FILTERS.map((one) => (
              <Button key={one} type="button" size="xs" variant={state.filter === one ? "secondary" : "ghost"} aria-pressed={state.filter === one} onClick={() => dispatch({ kind: PrTabEventKind.FilterChanged, filter: one })}>
                {filterLabel(one)} {filterCount(threads, one)}
              </Button>
            ))}
          </div>
          {load === "loading" ? <p role="status" className="px-3 py-2 text-xs text-muted-foreground">Loading comments…</p>
            : load === "failed" ? <p role="alert" className="px-3 py-2 text-xs text-destructive">The comments could not be loaded.</p>
            : threads.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">No comments yet.</p> : (
              <>
                {group("NEEDS REVIEW", groups.needsReview)}
                {group("CONVERSATION", groups.conversation)}
                {group("RESOLVED", groups.resolved)}
              </>
            )}
        </>
      )}
    </section>
  );
}
