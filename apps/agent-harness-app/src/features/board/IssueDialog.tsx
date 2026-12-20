import { LabelTargetKind } from "@agent-harness/protocol/Labels";
import { CheckIcon, CopyIcon, PencilIcon, XIcon } from "lucide-react";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

import { useBoardClient } from "./BoardClient";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { useCopied } from "../../lib/UseCopied";
import { openSession } from "../sessions/BackButton";
import { ISSUE_STATE, LinkTarget, canMove, linkRowsOf, stateLabel, targetsOf } from "./Board";
import type { BoardColumn, BoardIssue } from "./Board";
import { LabelChip, StatusIcon } from "./BoardParts";
import { BOARD_THIN_SCROLLBAR } from "./BoardScroll";
import { IssueMode, assigneeListOf, headerChipsOf, initialOf, nextMode, participantsOf } from "./IssueDialogModel";
import type { Participant } from "./IssueDialogModel";
import { openSessionAtTurn } from "./OpenAtTurn";
import { IssueDescription, IssueDescriptionField } from "./IssueDescription";
import { MilestoneSelect } from "./Milestones";
import { useComment, useIssueEvents, useMilestones, useUpdateIssue } from "./useBoard";
import { LabelsProvider, TargetLabels, useLabels } from "../labels/Labels";


const PLAIN = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

export const ISSUE_BODY_GRID = "grid grid-cols-1 gap-4 @2xl:grid-cols-[minmax(0,1fr)_15rem]";
const DIALOG_CLASS = "flex max-h-[90vh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl";
const SECTION_TITLE = "text-xs font-medium text-muted-foreground";
const EMPTY = "text-sm text-muted-foreground";

function eventText(event: { kind: string; actorRef: string; data: Record<string, unknown> | null }): string {
  const data = event.data ?? {};
  const detail = typeof data.text === "string" ? data.text : typeof data.to === "string" ? `${String(data.from ?? "")} -> ${data.to}` : typeof data.label === "string" ? data.label : "";
  return `${event.actorRef} ${event.kind.replace("_", " ")}${detail === "" ? "" : `: ${detail}`}`;
}

const dateOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

export function IssueDialog({ issue, onClose, onMove, readOnly = false, onOpenIssue, reference }: {
  issue: BoardIssue | null;
  onClose: () => void;
  onMove: (issue: BoardIssue, to: BoardColumn) => void;
  readOnly?: boolean;
  onOpenIssue?: (projectId: string, number: number) => void;
  reference?: { number: number; status: string; retry?: () => void };
}) {
  return (
    <Dialog open={issue !== null || reference !== undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent showCloseButton={issue === null} data-slot="issue-dialog" className={DIALOG_CLASS}>
        {issue === null ? reference === undefined ? null : (
          <div className="flex flex-col gap-2 p-4">
            <DialogTitle>Task #{reference.number}</DialogTitle>
            <DialogDescription>{reference.status}</DialogDescription>
            {reference.retry === undefined ? null : <Button type="button" onClick={reference.retry} variant="outline">Retry</Button>}
          </div>
        ) : <IssueForm key={issue.id + ":" + issue.updatedAt} issue={issue} onMove={onMove} readOnly={readOnly} onClose={onClose} onOpenIssue={onOpenIssue} />}
      </DialogContent>
    </Dialog>
  );
}

function useLinkRows(issue: BoardIssue) {
  const client = useBoardClient();
  const ids = [...new Set(issue.links.map((link) => link.sessionId).filter((id) => id !== ""))];
  const readable = useQueries({
    queries: ids.map((sessionId) => ({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), retry: false })),
    combine: (results) => new Set(ids.filter((_id, at) => results[at]?.isSuccess === true)),
  });
  return linkRowsOf(issue, (sessionId) => readable.has(sessionId));
}

function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground">
      {initialOf(name)}
    </span>
  );
}

function PersonList({ people, empty }: { people: readonly Participant[]; empty: string }) {
  return people.length === 0 ? (
    <p className={EMPTY}>{empty}</p>
  ) : (
    <ul className="flex flex-col gap-1.5 text-sm">
      {people.map((one) => (
        <li key={`${one.kind}:${one.ref}`} data-kind={one.kind} className="flex min-w-0 items-center gap-2">
          <Avatar name={one.ref} />
          <span className="min-w-0 truncate" style={PLAIN}>
            {one.ref}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SideSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-slot="issue-side-section" className="flex flex-col gap-2 border-b py-3 first:pt-0 last:border-b-0">
      <h3 className={SECTION_TITLE}>{title}</h3>
      {children}
    </section>
  );
}

function IssueLabels({ issue, readOnly }: { issue: BoardIssue; readOnly: boolean }) {
  const labels = useLabels(LabelTargetKind.Issue, issue.projectId);
  return <LabelsProvider value={labels}>{labels.ready ? <TargetLabels targetId={issue.id} name={`task #${issue.number}`} readOnly={readOnly} /> : <span className="flex flex-wrap gap-1">{issue.labels.map((label) => <LabelChip key={label} label={label} />)}</span>}{labels.error === null ? null : <Button type="button" size="sm" variant="outline" title={messageOf(labels.error)} onClick={() => void labels.refresh()}>Retry labels</Button>}</LabelsProvider>;
}

function IssueForm({ issue, onMove, readOnly, onClose, onOpenIssue }: {
  issue: BoardIssue;
  onMove: (issue: BoardIssue, to: BoardColumn) => void;
  readOnly: boolean;
  onClose: () => void;
  onOpenIssue: ((projectId: string, number: number) => void) | undefined;
}) {
  const [mode, setMode] = useState<IssueMode>(IssueMode.View);
  const [title, setTitle] = useState(issue.title);
  const [body, setBody] = useState(issue.body);
  const savedMilestoneId = issue.milestoneId ?? "";
  const [milestoneId, setMilestoneId] = useState(savedMilestoneId);
  const milestones = useMilestones(savedMilestoneId !== "" || mode === IssueMode.Edit ? issue.projectId : null);
  const milestoneTitle = milestones.data?.find(({ id }) => id === savedMilestoneId)?.title;
  const [text, setText] = useState("");
  const update = useUpdateIssue();
  const events = useIssueEvents(issue.id);
  const comment = useComment(issue.id);
  const { copied, copy } = useCopied();
  const editing = mode === IssueMode.Edit;
  const targets = readOnly ? [] : targetsOf(issue);
  const changed = title !== issue.title || body !== issue.body || milestoneId !== savedMilestoneId;
  const links = useLinkRows(issue);
  const chips = headerChipsOf(issue, links);
  const closed = issue.state === ISSUE_STATE.Closed;
  const finish = readOnly ? null : closed ? ({ label: "Reopen task", to: ISSUE_STATE.Open } as const) : canMove(issue, ISSUE_STATE.Closed) ? ({ label: "Close task", to: ISSUE_STATE.Closed } as const) : null;
  const cancel = (): void => {
    setTitle(issue.title);
    setBody(issue.body);
    setMilestoneId(savedMilestoneId);
    setMode((now) => nextMode(now, "cancel"));
  };
  const opened = dateOf(issue.createdAt);
  return (
    <>
      <header data-slot="issue-header" className="flex shrink-0 flex-col gap-2 border-b px-4 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {editing ? (
              <>
                <DialogTitle className="sr-only">Edit #{issue.number}</DialogTitle>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Title
                  <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} />
                </label>
              </>
            ) : (
              <DialogTitle className="text-lg leading-snug font-semibold">
                <span style={PLAIN}>{issue.title}</span> <span className="font-normal text-muted-foreground">#{issue.number}</span>
              </DialogTitle>
            )}
            <DialogDescription className="sr-only">{stateLabel(issue)}</DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {readOnly || editing ? null : (
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Edit task" title="Edit task" onClick={() => setMode((now) => nextMode(now, "edit"))}>
                <PencilIcon aria-hidden className="size-4" />
              </Button>
            )}
            <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={copied ? "Copied" : `Copy key #${issue.number}`} title={copied ? "Copied" : "Copy key"} onClick={() => void copy(`#${issue.number}`)}>
              {copied ? <CheckIcon aria-hidden className="copy-tick-in size-4" /> : <CopyIcon aria-hidden className="size-4" />}
            </Button>
            <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Close" title="Close" onClick={onClose}>
              <XIcon aria-hidden className="size-4" />
            </Button>
          </div>
        </div>
        <div data-slot="issue-header-chips" className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <span data-slot="issue-status" data-status={issue.state} className="inline-flex h-6 items-center gap-1.5 rounded-full border bg-muted/50 px-2.5 text-sm font-medium">
            <StatusIcon state={issue.state} className="size-3.5" />
            {stateLabel(issue)}
          </span>
          {chips.map((chip) => (
            <span key={chip.id} data-chip={chip.id} className="inline-flex h-6 max-w-64 items-center truncate rounded-full border px-2 text-muted-foreground">
              {chip.label}
            </span>
          ))}
        </div>
      </header>
      <FadeScroll data-slot="issue-content" className={`@container min-h-0 flex-1 overflow-y-auto px-4 py-4 ${BOARD_THIN_SCROLLBAR}`}>
        <div data-slot="issue-body" className={ISSUE_BODY_GRID}>
          <div className="flex min-w-0 flex-col gap-4">
            <section aria-label="Description" className="overflow-hidden rounded-lg border">
              <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-sm text-muted-foreground">
                <Avatar name={issue.createdByRef} />
                <span className="min-w-0 truncate">
                  <span className="font-medium text-foreground" style={PLAIN}>
                    {issue.createdByRef}
                  </span>
                  {opened === "" ? "" : ` opened on ${opened}`}
                </span>
              </div>
              <div className="px-3 py-3 text-sm">
                {editing ? (
                  <IssueDescriptionField value={body} onChange={setBody} rows={8} />
                ) : issue.body === "" ? (
                  <p className={EMPTY}>No description provided.</p>
                ) : (
                  <IssueDescription text={issue.body} {...(onOpenIssue === undefined ? {} : { onOpenIssue: (number) => onOpenIssue(issue.projectId, number) })} />
                )}
              </div>
            </section>
            {update.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {messageOf(update.error)}
              </p>
            ) : null}
            <section aria-label="Activity" className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">Activity</h3>
              {events.isPending ? <p className={EMPTY}>Loading…</p> : null}
              {events.data?.length === 0 ? <p className={EMPTY}>No activity yet</p> : null}
              <ul className="flex flex-col gap-1 border-l pl-3 text-sm">
                {(events.data ?? []).map((event) => (
                  <li key={event.id} data-kind={event.kind} style={PLAIN}>
                    {eventText(event)}
                  </li>
                ))}
              </ul>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Add a comment
                <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} className="font-normal" />
              </label>
              <div>
                <Button type="button" variant="secondary" disabled={text.trim() === "" || comment.isPending} onClick={() => comment.mutate(text.trim(), { onSuccess: () => setText("") })}>
                  Comment
                </Button>
              </div>
            </section>
          </div>
          <aside data-slot="issue-sidebar" aria-label="Task details" className="flex min-w-0 flex-col">
            <SideSection title="Assignees">
              <PersonList people={assigneeListOf(issue)} empty="No assignees" />
            </SideSection>
            <SideSection title="Labels">
              <IssueLabels issue={issue} readOnly={readOnly} />
            </SideSection>
            {editing && milestones.data !== undefined && milestones.data.length > 0 ? (
              <SideSection title="Milestone">
                <MilestoneSelect milestones={milestones.data} value={milestoneId} onChange={setMilestoneId} />
              </SideSection>
            ) : savedMilestoneId === "" ? null : (
              <SideSection title="Milestone">
                <p className="text-sm">{milestoneTitle ?? (milestones.isPending ? "Loading milestone?" : "Milestone unavailable")}</p>
              </SideSection>
            )}
            <SideSection title="Status">
              <p className="flex items-center gap-1.5 text-sm">
                <StatusIcon state={issue.state} className="size-3.5" />
                {stateLabel(issue)}
                {issue.closeReason === null ? "" : ` (${issue.closeReason.replace("_", " ")})`}
              </p>
            </SideSection>
            <SideSection title="Relationships">
              {links.length === 0 && issue.parentId === null ? <p className={EMPTY}>No relationships</p> : null}
              {issue.parentId === null ? null : <p className="text-sm text-muted-foreground">Part of a parent task</p>}
              {links.length === 0 ? null : (
                <ul className="flex flex-col gap-1 text-sm">
                  {links.map((row) => (
                    <li key={row.key} data-role={row.role} style={PLAIN}>
                      {row.target === LinkTarget.Text || row.sessionId === null ? (
                        row.label
                      ) : (
                        <button
                          type="button"
                          className="rounded-sm text-left underline underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => {
                            const sessionId = row.sessionId as string;
                            onClose();
                            if (row.target === LinkTarget.Turn && row.turnId !== null) {
                              openSessionAtTurn(sessionId, row.turnId);
                            } else {
                              openSession(sessionId);
                            }
                          }}
                        >
                          {row.label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </SideSection>
            <SideSection title="Participants">
              <PersonList people={participantsOf(issue, events.data ?? [])} empty="No participants" />
            </SideSection>
            {targets.length === 0 ? null : (
              <SideSection title="Issue actions">
                <NativeSelect size="sm" aria-label="Move to" value="" onChange={(event) => (event.target.value === "" ? undefined : onMove(issue, event.target.value as BoardColumn))}>
                  <option value="">Move to…</option>
                  {targets.map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.label}
                    </option>
                  ))}
                </NativeSelect>
              </SideSection>
            )}
          </aside>
        </div>
      </FadeScroll>
      <footer data-slot="issue-footer" className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-3 empty:hidden">
        {editing ? (
          <>
            <Button type="button" variant="outline" onClick={cancel}>
              Cancel
            </Button>
            <Button type="button" disabled={!changed || title.trim() === "" || update.isPending} onClick={() => update.mutate({ issue, changes: { title: title.trim(), body, ...(milestoneId === savedMilestoneId ? {} : { milestoneId: milestoneId || null }) } })}>
              Save
            </Button>
          </>
        ) : finish === null ? null : (
          <Button type="button" variant="outline" onClick={() => onMove(issue, finish.to)}>
            {finish.label}
          </Button>
        )}
      </footer>
    </>
  );
}
