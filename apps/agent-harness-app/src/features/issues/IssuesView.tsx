import { ArrowLeftIcon, ExpandIcon } from "lucide-react";
import { useEffect } from "react";

import type { Localization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";

import { Button } from "@/components/ui/button";

import type { GitTarget } from "../../client/Git";
import { assertNever } from "@agent-harness/client-sdk";
import type { GitPrUnavailableReason } from "../../client/PullRequests";
import { IssueDetail } from "./IssueDetail";
import { IssuesList } from "./IssuesList";
import { IssuesToolbar } from "./IssuesToolbar";
import { IssueFocusEventKind, IssueFocusPhase, dispatchIssueFocus, useIssueFocus } from "./IssueFocusRequest";
import { referenceIssueInChat, startSessionFromIssue } from "./IssueHandoff";
import type { IssueScope } from "./IssueHandoff";
import { IssuesViewEventKind, LoadPhase, issueCapabilityFlags } from "./IssuesState";
import { useIssues } from "./useIssues";

/** The text of a reason the provider gave for `unavailable`. */
export function unavailableReasonText(t: Localization["t"], reason: GitPrUnavailableReason): string {
  switch (reason) {
    case "no_remote": return t("app.issues.reasonNoRemote");
    case "unsupported_forge": return t("app.issues.reasonUnsupportedForge");
    case "cli_missing": return t("app.issues.reasonCliMissing");
    case "auth_required": return t("app.issues.reasonAuthRequired");
    default: return assertNever(reason, "issues unavailable reason");
  }
}

export const IssuesLayout = { Compact: "compact", Wide: "wide" } as const;
export type IssuesLayout = (typeof IssuesLayout)[keyof typeof IssuesLayout];

/**
 * The Issues view (plan 5.1). `compact` (the sidebar) shows the list, then the detail in its place with a Back row;
 * `wide` (the full-width screen) shows both side by side. Optional controls follow the capabilities of the provider, never its id.
 */
export function IssuesView({ target, repo, layout, scope, onOpenFullWidth }: {
  readonly target: GitTarget | null;
  readonly repo: string | null;
  readonly layout: IssuesLayout;
  readonly onOpenFullWidth?: () => void;
  /** The project (and focused session) the chat actions use. Without it Start session and Reference in chat are off. */
  readonly scope?: IssueScope;
}) {
  const { engine } = useLocalization();
  const issues = useIssues(target, repo);
  const { view, dispatch, page, capabilities } = issues;
  const flags = capabilities === null ? null : issueCapabilityFlags(capabilities);
  const compact = layout === IssuesLayout.Compact;
  const focus = useIssueFocus();
  const ready = target !== null && repo !== null;
  const projectId = scope?.projectId;
  // A request for an issue (the chip of a pull request) is taken once, and only by the view of its project.
  useEffect(() => {
    if (!ready || projectId === undefined || focus.phase !== IssueFocusPhase.Pending || focus.projectId !== projectId) return;
    dispatch({ kind: IssuesViewEventKind.IssueSelected, ref: focus.ref });
    dispatchIssueFocus({ kind: IssueFocusEventKind.Taken, projectId });
  }, [ready, projectId, focus, dispatch]);
  if (target === null || repo === null) return <p className="p-6 text-center text-sm text-muted-foreground">{engine.t("app.issues.noRepo")}</p>;

  const { list } = view;
  const toolbar = (
    <IssuesToolbar filter={view.filter} flags={flags} page={page} refreshing={list.phase === LoadPhase.Refreshing || list.phase === LoadPhase.Loading}
      trailing={compact && onOpenFullWidth !== undefined ? (
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={engine.t("app.issues.openFullWidth")} title={engine.t("app.issues.openFullWidth")} onClick={onOpenFullWidth}><ExpandIcon aria-hidden /></Button>
      ) : null}
      onChange={(change) => dispatch({ kind: IssuesViewEventKind.FilterChanged, change })}
      onNext={(cursor) => dispatch({ kind: IssuesViewEventKind.NextPage, cursor })}
      onPrevious={() => dispatch({ kind: IssuesViewEventKind.PreviousPage })}
      onRefresh={issues.refresh} />
  );
  const body = (() => {
    switch (list.phase) {
      case LoadPhase.Idle: case LoadPhase.Loading:
        return <p role="status" className="px-3 py-4 text-sm text-muted-foreground">{engine.t("app.issues.loading")}</p>;
      case LoadPhase.Error:
        return (
          <div role="alert" className="flex flex-col items-start gap-2 px-3 py-4 text-sm">
            <p>{engine.t("app.issues.failed")} {list.message}</p>
            <Button type="button" variant="outline" size="sm" onClick={issues.retry}>{engine.t("app.issues.retry")}</Button>
          </div>
        );
      case LoadPhase.Unavailable:
        return null;
      case LoadPhase.Ready: case LoadPhase.Refreshing:
        return (
          <>
            {list.phase === LoadPhase.Ready && list.errorLine !== undefined ? <p role="status" className="px-3 py-1 text-xs text-destructive">{engine.t("app.issues.staleLine", { error: list.errorLine })}</p> : null}
            {list.value.items.length === 0 ? <p className="px-3 py-4 text-sm text-muted-foreground">{engine.t("app.issues.empty")}</p>
              : <IssuesList items={list.value.items} selectedId={view.selected?.id ?? null} onSelect={(ref) => dispatch({ kind: IssuesViewEventKind.IssueSelected, ref })} />}
          </>
        );
    }
  })();
  if (list.phase === LoadPhase.Unavailable) {
    return (
      <div data-slot="issues-unavailable" data-reason={list.reason} className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <p className="max-w-full break-words">{engine.t("app.issues.unavailable")}</p>
        <p className="max-w-full break-words">{unavailableReasonText(engine.t, list.reason)}</p>
        {list.detail === "" ? null : <p className="max-w-full break-words text-xs">{list.detail}</p>}
        <Button type="button" variant="outline" size="sm" onClick={issues.retry}>{engine.t("app.issues.retry")}</Button>
      </div>
    );
  }

  const detail = view.selected === null ? null : (
    <IssueDetail key={view.selected.id} target={target} repo={repo} issueRef={view.selected} source={issues.detail.source} load={view.detail} issue={issues.detail.data}
      flags={flags}
      onStartSession={scope === undefined ? null : (one) => startSessionFromIssue(one, scope)} onReference={scope === undefined ? null : (one) => referenceIssueInChat(one, scope)} commentsFilter={view.commentsFilter} onCommentsFilter={(filter) => dispatch({ kind: IssuesViewEventKind.CommentsFilterChanged, filter })} />
  );
  const listPane = <div data-slot="issues-list-pane" className="flex min-h-0 min-w-0 flex-1 flex-col">{toolbar}{body}</div>;

  if (compact) {
    return view.selected === null ? <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{listPane}</div> : (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-(--chrome-height) shrink-0 items-center border-b px-2">
          <Button type="button" variant="ghost" size="xs" className="h-(--chrome-control-height) gap-1" onClick={() => dispatch({ kind: IssuesViewEventKind.IssueClosed })}><ArrowLeftIcon aria-hidden />{engine.t("app.issues.backToList")}</Button>
        </div>
        {detail}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex w-[28rem] max-w-[50%] shrink-0 flex-col border-r">{listPane}</div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{detail}</div>
    </div>
  );
}
