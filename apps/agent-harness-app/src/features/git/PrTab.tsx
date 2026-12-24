import { isAgentError } from "@agent-harness/client-sdk";
import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequestIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useReducer } from "react";

import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import type { GitTarget } from "../../client/Git";
import { gitPrActions, useGitPrCurrent, useGitPrDetail, usePrWatch } from "../../client/PullRequests";
import type { GitPrThread, GitPrUnavailableReason } from "../../client/PullRequests";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { openFile } from "../files/OpenFile";
import { pathLabel } from "../workspaces/ProjectCheckouts";
import { FailingChecksCallout, PrChecks, openOutside } from "./PrChecks";
import { PrComments } from "./PrComments";
import type { CommentActions } from "./PrComments";
import { PrCreate } from "./PrCreate";
import { requestIssueFocus } from "../issues/IssueFocusRequest";
import { showIssuesPanel } from "../surfaces/RightSidebarState";
import { handOffToChat } from "./PrHandoff";
import { PrActions, PrHeader } from "./PrHeader";
import { usePrLoad } from "./PrLoad";
import { LoadPhase, isBusy, staleLine } from "./PrLoadState";
import {
  BranchPhase, INITIAL_PR_TAB_STATE, MergePhase, PrTabEventKind, ReplyPhase, addressThreadPrompt, failingChecksOf, fixChecksPrompt, prFailureText, reducePrTab,
  summarizeCommentsPrompt, unavailableText,
} from "./PrTabState";

const failureOf = (error: unknown): string => prFailureText(isAgentError(error) ? error.code : null, messageOf(error));
const joinPath = (repo: string, path: string): string => `${repo.replace(/[\\/]+$/, "")}/${path.replace(/^[\\/]+/, "")}`;
const loadOf = (query: { readonly isPending: boolean; readonly isError: boolean }): "loading" | "failed" | "ready" => query.isPending ? "loading" : query.isError ? "failed" : "ready";

export function PrTab({ projectId, sessionId, target, repoPath, branch }: {
  readonly projectId: string;
  readonly sessionId?: string | undefined;
  readonly target: GitTarget;
  readonly repoPath: string | null;
  readonly branch: string | null;
}) {
  const client = useClient();
  const queries = useQueryClient();
  const [state, dispatch] = useReducer(reducePrTab, INITIAL_PR_TAB_STATE);
  const current = useGitPrCurrent(target, repoPath);
  const pr = current.data?.status === "ok" ? current.data.pr : null;
  const detail = useGitPrDetail(target, repoPath, pr?.number ?? null);
  // The host watch replaces the refetch on window focus: it reads once when the window is visible again.
  usePrWatch(target, repoPath, pr?.number ?? null);
  const load = usePrLoad(repoPath, pr?.number ?? null, current, detail);

  useEffect(() => { dispatch({ kind: PrTabEventKind.RepoChanged }); }, [repoPath]);

  const refresh = (): Promise<unknown> => queries.invalidateQueries({ queryKey: keys.git.pr.all });
  const refreshAll = (): Promise<unknown> => queries.invalidateQueries({ queryKey: keys.git.all });
  const api = repoPath === null ? null : gitPrActions(client, target, repoPath);
  const hand = (prompt: string): void => handOffToChat(prompt, { projectId, sessionId });

  if (repoPath === null) return <p className="p-6 text-center text-sm text-muted-foreground">No Git repository.</p>;
  if (load.phase === LoadPhase.Idle || load.phase === LoadPhase.Loading) return <p role="status" className="px-3 py-4 text-sm text-muted-foreground">Loading pull request…</p>;
  if (load.phase === LoadPhase.Error) {
    return <div role="alert" className="flex flex-col items-start gap-2 px-3 py-4 text-sm"><p>{load.message}</p><Button type="button" variant="outline" size="sm" onClick={() => void current.refetch()}>Try again</Button></div>;
  }

  if (load.phase === LoadPhase.Unavailable) {
    const reason = load.reason as GitPrUnavailableReason;
    return (
      <div data-slot="pr-unavailable" data-reason={reason} className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <GitPullRequestIcon aria-hidden className="size-6" />
        <p className="max-w-full break-words">{pathLabel(repoPath)} · {branch ?? "Detached HEAD"}</p>
        <p className="max-w-full break-words">{unavailableText(reason)}</p>
        <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => void refresh()}><RefreshCwIcon aria-hidden />Refresh</Button>
      </div>
    );
  }
  const { data, detail: held } = load.value;
  const stale = staleLine(load);
  if (data.status === "none") {
    const create = async (input: { readonly title: string; readonly body: string; readonly base: string; readonly draft: boolean }): Promise<void> => {
      if (api === null) return;
      dispatch({ kind: PrTabEventKind.CreateSubmitted });
      try {
        await api.create(input);
        dispatch({ kind: PrTabEventKind.CreateDone });
      } catch (error) {
        dispatch({ kind: PrTabEventKind.CreateFailed, message: failureOf(error) });
      } finally {
        void refreshAll();
      }
    };
    return <PrCreate branch={data.branch} defaultBase={data.defaultBranch} state={state} dispatch={dispatch} onSubmit={(input) => void create(input)} />;
  }

  const open = held?.pr ?? data.pr;
  const threads: readonly GitPrThread[] = held?.threads ?? [];
  const checks = held?.checks ?? [];
  const failing = failingChecksOf(checks);
  const run = async (call: (actions: ReturnType<typeof gitPrActions>) => Promise<unknown>, done: () => void, failed: (message: string) => void, all = false): Promise<void> => {
    if (api === null) return;
    try {
      await call(api);
      done();
    } catch (error) {
      failed(failureOf(error));
    } finally {
      void (all ? refreshAll() : refresh());
    }
  };
  const actions: CommentActions = {
    onOpenFile: (path) => openFile(projectId, joinPath(repoPath, path), sessionId),
    onSummarize: () => hand(summarizeCommentsPrompt(open, threads)),
    onAddress: (thread) => hand(addressThreadPrompt(open, thread)),
    onResolve: (thread) => {
      dispatch({ kind: PrTabEventKind.NoticeDismissed });
      void run((a) => a.resolveThread(open.number, thread.id, !thread.isResolved), () => undefined, (message) => dispatch({ kind: PrTabEventKind.NoticeShown, message }));
    },
    onSendComment: (body) => {
      dispatch({ kind: PrTabEventKind.ComposerSent });
      void run((a) => a.comment(open.number, body), () => dispatch({ kind: PrTabEventKind.ComposerDone }), (message) => dispatch({ kind: PrTabEventKind.ComposerFailed, message }));
    },
    onSendReply: (thread, body) => {
      dispatch({ kind: PrTabEventKind.ReplySent, threadId: thread.id });
      void run((a) => a.comment(open.number, body, thread.id), () => dispatch({ kind: PrTabEventKind.ReplyDone, threadId: thread.id }), (message) => dispatch({ kind: PrTabEventKind.ReplyFailed, threadId: thread.id, message }));
    },
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
<<<<<<< HEAD
      <PrHeader pr={open} stack={held?.stack ?? null} onOpenStackPr={(member) => openOutside(member.url)} refreshing={isBusy(load) || current.isFetching} onRefresh={() => void refresh()} />
=======
      <PrHeader pr={open} refreshing={isBusy(load) || current.isFetching} onRefresh={() => void refresh()} onOpenIssue={(ref) => { requestIssueFocus(projectId, ref); showIssuesPanel(); }} />
>>>>>>> step/f8
      <PrActions pr={open} state={state} dispatch={dispatch}
        onUpdateBranch={() => {
          dispatch({ kind: PrTabEventKind.UpdateBranchStarted });
          void run((a) => a.updateBranch(open.number), () => dispatch({ kind: PrTabEventKind.UpdateBranchDone }), (message) => dispatch({ kind: PrTabEventKind.UpdateBranchFailed, message }), true);
        }}
        onMerge={() => {
          if (state.merge.phase === MergePhase.Merging) return;
          dispatch({ kind: PrTabEventKind.MergeConfirmed });
          void run((a) => a.merge(open.number, state.method), () => dispatch({ kind: PrTabEventKind.MergeDone }), (message) => dispatch({ kind: PrTabEventKind.MergeFailed, message }), true);
        }} />
      {stale === null ? null : <p role="status" data-slot="pr-stale" className="shrink-0 border-b px-3 py-1 text-xs text-muted-foreground">{stale}</p>}
      {state.notice === null ? null : <p role="alert" data-slot="pr-notice" className="shrink-0 border-b px-3 py-1 text-xs text-destructive">{state.notice}</p>}
      <FailingChecksCallout failing={open.counts.failing} onFix={() => hand(fixChecksPrompt(open, failing))} />
      <PrChecks pr={open} checks={checks} state={loadOf(detail)} />
      <PrComments threads={threads} load={loadOf(detail)} state={state} dispatch={dispatch} actions={actions} busy={state.branch.phase === BranchPhase.Pending || state.reply.phase === ReplyPhase.Sending} />
    </div>
  );
}
