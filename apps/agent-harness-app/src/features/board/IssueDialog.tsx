import { useQueries } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { openSession } from "../sessions/BackButton";
import { BOARD_COLUMNS, LinkTarget, assigneeLabel, linkRowsOf, targetsOf } from "./Board";
import { openSessionAtTurn } from "./OpenAtTurn";
import type { BoardColumn, BoardIssue } from "./Board";
import { useComment, useIssueEvents, useUpdateIssue } from "./useBoard";

// One issue in full: title and body to edit (a save is compare-and-set on the card's `updatedAt`), where it can move, the assignee and the log
// with a comment box. Everything an issue holds is untrusted text from people and agents: it is shown as plain text, never as HTML or markdown.

const PLAIN = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

/** One log line: the actor and what happened, from the event's kind and `data`. */
function eventText(event: { kind: string; actorRef: string; data: Record<string, unknown> | null }): string {
  const data = event.data ?? {};
  const detail = typeof data.text === "string" ? data.text : typeof data.to === "string" ? `${String(data.from ?? "")} -> ${data.to}` : typeof data.label === "string" ? data.label : "";
  return `${event.actorRef} ${event.kind.replace("_", " ")}${detail === "" ? "" : `: ${detail}`}`;
}

export function IssueDialog({ issue, onClose, onMove, readOnly = false }: { issue: BoardIssue | null; onClose: () => void; onMove: (issue: BoardIssue, to: BoardColumn) => void; readOnly?: boolean }) {
  return (
    <Dialog open={issue !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">{issue === null ? null : <IssueForm key={`${issue.id}:${issue.updatedAt}`} issue={issue} onMove={onMove} readOnly={readOnly} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

/** The rows of the Links section; a session the viewer can read (`sessions.get` answers) is openable, any other stays plain text. */
function useLinkRows(issue: BoardIssue) {
  const client = useClient();
  const ids = [...new Set(issue.links.map((link) => link.sessionId).filter((id) => id !== ""))];
  const readable = useQueries({
    queries: ids.map((sessionId) => ({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), retry: false })),
    combine: (results) => new Set(ids.filter((_id, at) => results[at]?.isSuccess === true)),
  });
  return linkRowsOf(issue, (sessionId) => readable.has(sessionId));
}

function IssueForm({ issue, onMove, readOnly, onClose }: { issue: BoardIssue; onMove: (issue: BoardIssue, to: BoardColumn) => void; readOnly: boolean; onClose: () => void }) {
  const [title, setTitle] = useState(issue.title);
  const [body, setBody] = useState(issue.body);
  const [text, setText] = useState("");
  const update = useUpdateIssue();
  const events = useIssueEvents(issue.id);
  const comment = useComment(issue.id);
  const targets = readOnly ? [] : targetsOf(issue);
  const changed = title !== issue.title || body !== issue.body;
  const column = BOARD_COLUMNS.find((one) => one.id === issue.state)?.label ?? issue.state;
  const owner = assigneeLabel(issue);
  const links = useLinkRows(issue);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          #{issue.number} <span style={PLAIN}>{issue.title}</span>
        </DialogTitle>
        <DialogDescription>
          {column}
          {owner === "" ? "" : `, assigned to ${owner}`}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Description
          <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={5} className="font-normal" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={!changed || title.trim() === "" || update.isPending} onClick={() => update.mutate({ issue, changes: { title: title.trim(), body } })}>
            Save
          </Button>
          {targets.length === 0 ? null : (
            <NativeSelect size="sm" aria-label="Move to" value="" onChange={(event) => (event.target.value === "" ? undefined : onMove(issue, event.target.value as BoardColumn))}>
              <option value="">Move to…</option>
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
        {update.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {messageOf(update.error)}
          </p>
        ) : null}
      </div>
      {links.length === 0 ? null : (
        <section aria-label="Links" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Links</h3>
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
        </section>
      )}
      <section aria-label="Activity" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Activity</h3>
        {events.isPending ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {events.data?.length === 0 ? <p className="text-sm text-muted-foreground">No activity yet</p> : null}
        <ul className="flex flex-col gap-1 text-sm">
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
          <Button
            type="button"
            variant="secondary"
            disabled={text.trim() === "" || comment.isPending}
            onClick={() => comment.mutate(text.trim(), { onSuccess: () => setText("") })}
          >
            Comment
          </Button>
        </div>
      </section>
    </>
  );
}

