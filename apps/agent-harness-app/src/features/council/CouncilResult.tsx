import { useState } from "react";
import { MessagesSquareIcon, UsersIcon } from "lucide-react";
import { MemberKind, MemberStatus, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { CouncilRun } from "@agent-harness/plugin-council/Ui";

import { Button } from "@/components/ui/button";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { AgentBlock } from "../chat/AgentBlocks";
import { BlockBubble } from "../chat/MessageBubble";
import { OpenSessionsBesideButton } from "../layout/OpenSessionsBesideButton";
import { Markdown } from "../markdown/Markdown";
import { useFlag } from "../settings/Flags";
import { memberLabel } from "./Council";
import { CouncilReplyMetadata, CouncilRunDetails, CouncilTotals } from "./CouncilRun";
import { agentLabel } from "../subagents/Rows";
import { useCouncilAvailable, useCouncilRuns } from "./useCouncil";

const REPLY_STATUS = {
  [MemberStatus.Pending]: "Waiting for reply",
  [MemberStatus.Failed]: "Failed",
  [MemberStatus.TimedOut]: "Timed out",
  [MemberStatus.Canceled]: "Canceled",
} as const;

function CouncilReplies({ run, dock }: { readonly run: CouncilRun; readonly dock: boolean }) {
  const states = "members" in run.state ? run.state.members : [];
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger chevron="after-title">
        <TraceLine><TraceIcon><MessagesSquareIcon /></TraceIcon><TraceTitle>Member replies</TraceTitle><TraceChevron /></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <FadeScroll axis="x" className="flex min-w-0 items-start gap-2 overflow-x-auto pb-2" role="region" aria-label="Council member replies" tabIndex={0} data-slot="council-member-replies">
          {run.preset.members.slice(0, run.preset.count).map((member, index) => {
            const name = memberLabel(member);
            const state = states[index];
            const childId = run.memberSessions?.[index] ?? (state?.status === MemberStatus.Completed ? state.reply.childSessionId : undefined);
            return (
              <section key={index} data-slot="council-member-reply" className="flex w-72 max-w-[85%] shrink-0 flex-col gap-1 rounded-lg border bg-muted/50 p-2 text-sm text-foreground">
                <div className="flex min-w-0 items-center justify-between gap-1">
                  <h3 className="truncate font-medium" title={name}>{name}</h3>
                  {dock && childId !== undefined ? <OpenSessionsBesideButton name={member.role ?? name} sessionIds={[childId]} /> : null}
                </div>
                {state?.status === MemberStatus.Completed ? (
                  <>
                    <FadeScroll className="max-h-64 min-w-0 overflow-y-auto" gutter="auto" role="region" aria-label={`Reply from ${name}`} tabIndex={0}>
                      <Markdown>{state.reply.text}</Markdown>
                    </FadeScroll>
                    <CouncilReplyMetadata label={member.role ?? (member.kind === MemberKind.Agent ? agentLabel(member.agentId) : "Member")} reply={state.reply} fallbackModel={member.model} />
                  </>
                ) : (
                  <p className="text-muted-foreground">{state?.status === MemberStatus.Failed && state.reason !== "" ? state.reason : REPLY_STATUS[state?.status ?? MemberStatus.Pending]}</p>
                )}
              </section>
            );
          })}
        </FadeScroll>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function CouncilResult({ block, sessionId, clampKey }: { readonly block: AgentBlock; readonly sessionId: string | undefined; readonly clampKey: string }) {
  const available = useCouncilAvailable(sessionId ?? null);
  const canInspect = available && Boolean(sessionId) && block.job !== null;
  const query = useCouncilRuns(sessionId ?? "", canInspect);
  const run = canInspect ? query.data?.find((one) => one.id === block.job) : undefined;
  const dock = useFlag("dockEnabled");
  const sessionIds = run === undefined || !("members" in run.state) ? [] : run.state.members.flatMap((member, index) => {
    const child = run.memberSessions?.[index] ?? (member.status === MemberStatus.Completed ? member.reply.childSessionId : undefined);
    return child === undefined ? [] : [child];
  });
  const [details, setDetails] = useState(false);

  return (
    <Trace data-slot="council-result">
      <TraceCollapsible>
        <div className="flex min-w-0 items-center gap-1">
          <TraceCollapsibleTrigger chevron="after-title" className="min-w-0 flex-1">
            <TraceLine data-phase="message"><TraceIcon><UsersIcon /></TraceIcon><TraceTitle>Message from Council</TraceTitle><TraceChevron /></TraceLine>
          </TraceCollapsibleTrigger>
          {dock && sessionIds.length > 0 ? <OpenSessionsBesideButton name="Council members" sessionIds={sessionIds} /> : null}
        </div>
        <TraceCollapsibleContent className="space-y-2">
          <BlockBubble text={run?.state.phase === RunPhase.Completed ? run.state.answer.text : block.text} meta={[]} clampKey={clampKey} />
          {run?.state.phase === RunPhase.Completed ? <CouncilReplyMetadata label="Chair" reply={run.state.answer} fallbackModel={run.chair === undefined ? run.preset.chair : run.chair.model} /> : null}
          {run === undefined ? null : <CouncilTotals run={run} />}
          {run === undefined ? null : <CouncilReplies run={run} dock={dock} />}
          {canInspect && run === undefined && query.isError ? <p role="alert" className="text-xs">Member replies could not be loaded. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p> : null}
          {canInspect ? <Button type="button" variant="ghost" size="sm" onClick={() => setDetails(true)}>View run</Button> : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {details && canInspect && sessionId !== undefined && block.job !== null ? <CouncilRunDetails sessionId={sessionId} runId={block.job} onClose={() => setDetails(false)} /> : null}
    </Trace>
  );
}
