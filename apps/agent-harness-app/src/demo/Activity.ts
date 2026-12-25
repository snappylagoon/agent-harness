import { SessionActivity } from "@agent-harness/protocol";
import { WireTurnState } from "@agent-harness/protocol/DelegateState";

import type { DemoContext } from "./Context";

const TURN_STATES: ReadonlySet<string> = new Set([WireTurnState.Pending, WireTurnState.Running, WireTurnState.AwaitingTool]);

/** The demo's `sessions.activity`: the same rule as the host, from the demo's turns and running jobs (it has no processes). */
export function demoActivity(context: DemoContext, jobSessionIds: readonly string[]): { sessionId: string; projectId: string | null; activity: SessionActivity }[] {
  const activity = new Map<string, SessionActivity>();
  for (const session of context.sessions.values()) {
    const latest = context.timelineTurns(session.id, session.activeTimelineId).at(-1);
    if (latest !== undefined && !latest.ended && TURN_STATES.has(latest.state)) activity.set(session.id, SessionActivity.Turn);
    else if (jobSessionIds.includes(session.id)) activity.set(session.id, SessionActivity.Background);
  }
  for (const id of [...activity.keys()]) {
    let parentId = context.sessions.get(id)?.parentSessionId ?? null;
    while (parentId !== null && !activity.has(parentId)) {
      activity.set(parentId, SessionActivity.Background);
      parentId = context.sessions.get(parentId)?.parentSessionId ?? null;
    }
  }
  return [...activity].map(([sessionId, state]) => ({ sessionId, projectId: context.projectIdOfSession?.(sessionId) ?? null, activity: state }));
}
