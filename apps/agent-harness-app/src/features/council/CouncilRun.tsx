import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CouncilQuestionStatus, JoinIsolation, MemberKind, MemberStatus, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { CouncilQuestion, CouncilRun, Reply } from "@agent-harness/plugin-council/Ui";
import { UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MessageContent } from "@/components/ui/message";
import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useDelegatesOfRoot } from "../subagents/useDelegates";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { BlockBubble } from "../chat/MessageBubble";
import { MessageRow } from "../chat/MessageReveal";
import { UserMessageBubble } from "../chat/UserMessageBubble";
import { ReplyMetadata } from "../chat/ReplyMetadata";
import { Markdown } from "../markdown/Markdown";
import { SubAgentGroup } from "../chat/SubAgentRows";
import type { Entry } from "../chat/SubAgentRows";
import { GroupKind, RowState, formatElapsed, tokenLabel } from "../subagents/Rows";
import { activeCouncil, memberLabel } from "./Council";
import { useCouncilAvailable, useCouncilRun } from "./useCouncil";

const PHASE_LABEL = {
  [RunPhase.FanningOut]: "Starting members", [RunPhase.Waiting]: "Members working", [RunPhase.HandedOver]: "Chair answering",
  [RunPhase.Failed]: "Failed", [RunPhase.Canceled]: "Canceled",
};

export function CouncilReplyMetadata({ label, reply, fallbackModel }: {
  readonly label: string;
  readonly reply: Reply;
  readonly fallbackModel: string | undefined;
}) {
  const address = reply.model || fallbackModel;
  if (!address && reply.totalTokens === undefined && reply.elapsedMs === undefined && reply.endedAt === undefined) return null;
  return <ReplyMetadata
    slot="council-reply-metadata"
    label={label}
    address={address}
    totalTokens={reply.totalTokens}
    endedAt={reply.endedAt}
    elapsedMs={reply.elapsedMs}
  />;
}

export function CouncilTotals({ run }: { readonly run: CouncilRun }) {
  const { answer, members } = run;
  if (answer === undefined) return null;
  const counts = [answer.totalTokens, ...members.map((member) =>
    member.reply?.totalTokens)];
  const reported = counts.filter((count) => count !== undefined);
  const total = reported.reduce((sum, count) => sum + count, 0);
  const took = answer.endedAt === undefined || run.startedAt === undefined ? NaN
    : Date.parse(answer.endedAt) - run.startedAt;
  const tokens = reported.length === 0 ? null
    : `${tokenLabel(total)} ${reported.length === counts.length ? "tokens" : "reported tokens"}`;
  const elapsed = Number.isFinite(took) && took >= 0 ? formatElapsed(took) : null;
  if (tokens === null && elapsed === null) return null;
  return <p className="text-xs text-muted-foreground">{["Council total", tokens, elapsed].filter(Boolean).join(" · ")}</p>;
}

const CHANGED_FILES_SHOWN = 5;

/** The join summary line: phase, replies against the quorum. */
export function RunSummary({ run }: { readonly run: CouncilRun }) {
  const replies = run.members.filter((member) => member.status === MemberStatus.Completed).length;
  return <span role="status">{PHASE_LABEL[run.phase]} · {replies}/{run.preset.count} replies, quorum {run.minimumReplies}</span>;
}

/** Wrap-up time, read-only and isolation facts of the join. */
export function JoinFacts({ run }: { readonly run: CouncilRun }) {
  const shared = !run.readOnly && run.isolation === JoinIsolation.Shared;
  return <ul className="space-y-0.5 text-xs text-muted-foreground" data-slot="council-join-facts">
    <li>Wrap-up after {run.wrapUpSeconds}s{run.wrapUpDue ? " · Wrap-up requested" : ""}</li>
    {run.readOnly ? <li>Read only</li> : null}
    {!run.readOnly && run.isolation === JoinIsolation.Worktree ? <li>Each member works in its own worktree</li> : null}
    {shared ? <li role="alert" className="text-amber-600">Members share one workspace and may overwrite each other.</li> : null}
  </ul>;
}

/** Per member changed files (truncated with a count) and the reply warning. */
export function JoinChanges({ run }: { readonly run: CouncilRun }) {
  const rows = run.members.flatMap((member) => {
    const files = member.reply?.changedFiles ?? [];
    const warning = member.reply?.warning;
    if (files.length === 0 && warning === undefined) return [];
    const preset = run.preset.members[member.index];
    return [{ index: member.index, name: preset === undefined ? `Member ${member.index + 1}` : memberLabel(preset), files, warning }];
  });
  if (rows.length === 0) return null;
  return <ul className="space-y-1 text-xs" data-slot="council-join-changes">
    {rows.map(({ index, name, files, warning }) => <li key={index}>
      {files.length === 0 ? null : <span><span className="font-medium">{name}</span> changed {files.slice(0, CHANGED_FILES_SHOWN).join(", ")}{files.length > CHANGED_FILES_SHOWN ? ` and ${files.length - CHANGED_FILES_SHOWN} more` : ""}</span>}
      {warning === undefined ? null : <p className="text-amber-600">{files.length === 0 ? `${name}: ` : ""}{warning}</p>}
    </li>)}
  </ul>;
}

function StopCouncil({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const client = useClient();
  const stop = useMutation({ mutationFn: async () => {
    const result = await client.commands.run({ sessionId, command: "council:stop", arguments: `run="${run.id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` });
    if (result.kind === "action" && !result.ok) throw new Error(result.message);
  } });
  if (!activeCouncil(run)) return null;
  return <>
    <Button type="button" size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>{stop.isPending ? "Stopping…" : "Stop Council"}</Button>
    {stop.isError ? <p role="alert" className="text-destructive">{messageOf(stop.error)}</p> : null}
  </>;
}

function RunBody({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const members = run.members;
  const answer = run.answer ?? null;
  const chairSessionId = answer?.childSessionId;
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center gap-3"><RunSummary run={run} /><StopCouncil run={run} sessionId={sessionId} /></div>
    <JoinFacts run={run} />
    <JoinChanges run={run} />
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {run.chair === undefined ? <><dt>Preset</dt><dd>{run.preset.name}</dd></> : null}
      <dt>Question</dt><dd className="break-words">{run.focus || "Current discussion"}</dd>
      <dt>Chair</dt><dd>{run.chair === undefined ? run.preset.chair : memberLabel(run.chair)}</dd>
      <dt>Minimum replies</dt><dd>{run.preset.minimumReplies}</dd>
    </dl>
    {run.brief.context === "" ? null : <details><summary className="cursor-pointer">Saved context</summary><pre className="whitespace-pre-wrap break-words text-xs">{run.brief.context}</pre></details>}
    {run.phase === RunPhase.Failed ? <p role="alert">Council failed: too few successful replies. Saved replies are below.</p> : null}
    {run.preset.members.map((member, index) => {
      const state = members[index];
      return <section key={index} className="space-y-2 rounded border p-3">
        <h3 className="font-medium">{memberLabel(member)}</h3>
        <p className="text-xs text-muted-foreground">{state?.status ?? MemberStatus.Pending}</p>
        {state?.status === MemberStatus.Completed && state.reply !== undefined ? <>
          <Markdown>{state.reply.text}</Markdown>
          <CouncilReplyMetadata label={member.role ?? "Member"} reply={state.reply} fallbackModel={member.model} />
          {state.reply.costUsd === undefined ? null : <p className="text-xs">Usage: ${state.reply.costUsd.toFixed(4)}</p>}
          {(state.sessionId ?? state.reply.childSessionId) === undefined ? null : <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent((state.sessionId ?? state.reply?.childSessionId)!)}`)}>Open member session</button>}
        </> : state?.status === MemberStatus.Failed ? <p role="alert">{state.reason}</p> : null}
      </section>;
    })}
    {answer === null ? null : <section className="space-y-2">
      <h3 className="font-medium">Council answer</h3>
      <Markdown>{answer.text}</Markdown>
      <CouncilReplyMetadata label="Chair" reply={answer} fallbackModel={run.chair === undefined ? run.preset.chair : run.chair.model} />
      <CouncilTotals run={run} />
      {answer.costUsd === undefined ? null : <p className="text-xs">Chair usage: ${answer.costUsd.toFixed(4)}</p>}
      {chairSessionId === undefined ? null : <button type="button" className="underline" onClick={() => navigate(`${SESSIONS_ROUTE}/${encodeURIComponent(chairSessionId)}`)}>Open chair session</button>}
    </section>}
  </div>;
}

export function CouncilRunDetails({ sessionId, runId, onClose }: { readonly sessionId: string; readonly runId: string; readonly onClose: () => void }) {
  const available = useCouncilAvailable(sessionId);
  const query = useCouncilRun(sessionId, runId, available);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>Council run</DialogTitle><DialogDescription>{runId}</DialogDescription></DialogHeader>
      {!available ? <p>Council is unavailable.</p> : query.isPending ? <p role="status">Loading Council run…</p> : query.isError ? <p role="alert">{messageOf(query.error)} <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p> : <RunBody run={query.data} sessionId={sessionId} />}
    </DialogContent>
  </Dialog>;
}

const SETTLED_ROW: Readonly<Record<string, RowState>> = {
  [MemberStatus.Completed]: RowState.Done, [MemberStatus.Failed]: RowState.Failed,
  [MemberStatus.TimedOut]: RowState.Failed, [MemberStatus.Canceled]: RowState.Failed,
};

/** One child-session entry per join member that has a session. */
export function entriesOfJoin(run: CouncilRun): Entry[] {
  return run.members.flatMap((state) => {
    if (state.sessionId === undefined) return [];
    const member = run.preset.members[state.index];
    const agentRef = member === undefined ? "" : member.kind === MemberKind.Agent ? member.agentId : member.model ?? "";
    return [{ key: state.sessionId, sessionId: state.sessionId, agentRef, task: member === undefined ? "" : memberLabel(member), result: null, settled: SETTLED_ROW[state.status] }];
  });
}

export function CouncilStart({ run, sessionId }: { readonly run: CouncilRun; readonly sessionId: string }) {
  const [details, setDetails] = useState(false);
  const entries = entriesOfJoin(run);
  return <div data-tool="council" className="space-y-2 text-sm">
    <SubAgentGroup kind={activeCouncil(run) ? GroupKind.KickedOff : GroupKind.Reported} entries={entries} sessionId={sessionId} grouped />
    <JoinFacts run={run} />
    <JoinChanges run={run} />
    {run.brief.context === "" ? null : <details><summary>Context</summary><Markdown>{run.brief.context}</Markdown></details>}
    <div className="flex flex-wrap items-center gap-2">
      <RunSummary run={run} />
      <Button type="button" variant="ghost" size="sm" onClick={() => setDetails(true)}>View run</Button>
      <StopCouncil run={run} sessionId={sessionId} />
    </div>
    {details ? <CouncilRunDetails sessionId={sessionId} runId={run.id} onClose={() => setDetails(false)} /> : null}
  </div>;
}

export function CouncilQuestionRow({ run, question, sessionId }: { readonly run: CouncilRun; readonly question: CouncilQuestion; readonly sessionId: string }) {
  const [open, setOpen] = useState(true);
  const member = run.preset.members[question.memberIndex];
  const state = run.members[question.memberIndex];
  const savedModel = question.model || state?.reply?.model || member?.model;
  const childId = state?.sessionId;
  const { query } = useDelegatesOfRoot(open && !savedModel && childId !== undefined ? sessionId : null);
  const model = savedModel || query.data?.find(({ id }) => id === childId)?.model;
  const identity = member?.role ?? (member?.kind === MemberKind.Agent ? member.agentId : "Member");
  const label = `Question from Council${member?.role ? ` · ${member.role}` : ""}`;
  return <div className="space-y-2" data-slot="council-question">
    <Trace>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger chevron="after-title">
          <TraceLine><TraceIcon><UsersIcon /></TraceIcon><TraceTitle>{label}</TraceTitle><TraceChevron /></TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="space-y-2">
          <BlockBubble text={question.text} meta={[]} clampKey={question.id} />
          {model ? <ReplyMetadata label={identity} address={model} totalTokens={undefined} slot="council-question-metadata" /> : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
    {question.status === CouncilQuestionStatus.Answered
      ? <CouncilUserMessage id={question.id} text={question.reply} /> : null}
  </div>;
}

export function CouncilUserMessage({ id, text }: { readonly id: string; readonly text: string }) {
  return <MessageRow align="end"><MessageContent><UserMessageBubble messageKey={`council:${id}:user`} text={text} /></MessageContent></MessageRow>;
}
