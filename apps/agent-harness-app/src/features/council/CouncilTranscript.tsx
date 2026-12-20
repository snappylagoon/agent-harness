import { Fragment, useMemo } from "react";
import { CouncilQuestionStatus, CouncilRunMode, RunPhase, type CouncilQuestion, type CouncilRun } from "@agent-harness/plugin-council/Ui";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import { questionAskOf } from "../chat/ComposerContextMenuAsk";
import { CouncilQuestionRow, CouncilStart, CouncilUserMessage } from "./CouncilRun";
import { useCouncilAvailable, useCouncilRuns } from "./useCouncil";

const ActivityKind = { Started: "started", Question: "question" } as const;
type Activity = { readonly id: string; readonly at: number; readonly run: CouncilRun } & (
  | { readonly kind: typeof ActivityKind.Started }
  | { readonly kind: typeof ActivityKind.Question; readonly question: CouncilQuestion }
);

export function pendingCouncilQuestion(anchors: ReadonlyMap<string | null, readonly Activity[]>) {
  const pending = [...anchors.values()].flat()
    .filter((row) => row.kind === ActivityKind.Question && row.question.status === CouncilQuestionStatus.Pending && row.run.state.phase === RunPhase.Deliberating)
    .sort((first, second) => first.at - second.at)[0];
  if (pending === undefined || pending.kind !== ActivityKind.Question) return null;
  const { question, run } = pending;
  const ask = questionAskOf({ askId: question.id, callId: question.id, turnId: question.afterTurnId ?? "" }, {
    title: "Question from Council",
    description: question.form === undefined ? "" : [question.form.title, question.form.description].filter(Boolean).join(" — "),
    questions: question.form === undefined
      ? [{ id: question.id, title: question.text }]
      : question.form.questions,
  });
  return { ask: { ...ask, linkChosenFolder: false as const }, question, runId: run.id };
}

export function useCouncilTranscript(sessionId: string, timelineId: string | null) {
  const available = useCouncilAvailable(sessionId);
  const { data } = useCouncilRuns(sessionId, available);
  return useMemo(() => {
    const anchors = new Map<string | null, Activity[]>();
    if (!available || timelineId === null) return anchors;
    const add = (after: string | null, activity: Activity) => {
      const entries = anchors.get(after);
      if (entries === undefined) anchors.set(after, [activity]);
      else entries.push(activity);
    };
    for (const run of data ?? []) {
      const origin = run.brief.origin;
      if (origin?.timelineId !== timelineId || run.startedAt === undefined) continue;
      add(origin.turnId, { id: run.id, at: run.startedAt, kind: ActivityKind.Started, run });
      for (const question of run.questions ?? []) {
        add(question.afterTurnId, { id: question.id, at: question.askedAt, kind: ActivityKind.Question, run, question });
      }
    }
    for (const entries of anchors.values()) entries.sort((first, second) => first.at - second.at);
    return anchors;
  }, [available, data, timelineId]);
}

export function CouncilTranscriptRows({ rows, sessionId, inline = false }: { readonly rows: readonly Activity[] | undefined; readonly sessionId: string; readonly inline?: boolean }) {
  return rows?.map((row) => {
    const body = row.kind === ActivityKind.Started ? <>
      {row.run.mode === CouncilRunMode.Conversation ? null : <CouncilUserMessage id={row.id} text={row.run.focus} />}
      <CouncilStart run={row.run} sessionId={sessionId} />
    </>
      : <CouncilQuestionRow run={row.run} question={row.question} sessionId={sessionId} />;
    return inline ? <Fragment key={row.id}>{body}</Fragment>
      : <MessageScrollerItem key={row.id} messageId={row.id}>{body}</MessageScrollerItem>;
  });
}
