import { ProcessState } from "@agent-harness/agent";
import type { ProcessChange, ProcessListener } from "@agent-harness/agent";
import { sessionIdOfConversation } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";

export type ProcessPublish = (type: typeof EventType.ProcessStarted | typeof EventType.ProcessExited, sessionId: string, processId: string) => void;

/** The sessions with a running process, over every process registry that reports here. Memory only: processes die with the host. */
export class RunningProcesses {
  private readonly bySession = new Map<string, Set<string>>();
  private publish: ProcessPublish = () => undefined;

  attach(publish: ProcessPublish): void {
    this.publish = publish;
  }

  readonly listener: ProcessListener = (change: ProcessChange) => {
    if (change.conversationId === null) return;
    const sessionId = sessionIdOfConversation(change.conversationId);
    const running = this.bySession.get(sessionId) ?? new Set<string>();
    if (change.state === ProcessState.Running) {
      this.bySession.set(sessionId, running.add(change.processId));
      this.publish(EventType.ProcessStarted, sessionId, change.processId);
    } else if (running.delete(change.processId)) {
      if (running.size === 0) this.bySession.delete(sessionId);
      this.publish(EventType.ProcessExited, sessionId, change.processId);
    }
  };

  sessionIds(): readonly string[] {
    return [...this.bySession.keys()];
  }
}
