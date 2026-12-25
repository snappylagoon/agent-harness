
import { AiCallerKind } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiAgentCommandName } from "../events/Kinds";

export type AiSteer = {
  command: AiAgentCommandName;
  message: AiMessage;
  reason: string | null;
  by: string | null;
  ref: string | null;
  commandId: string | null;
  interrupt: boolean;
};

export function aiSteer(
  command: AiAgentCommandName,
  message: AiMessage,
  options: { reason?: string | null; by?: string | null; ref?: string | null; interrupt?: boolean } = {},
): AiSteer {
  const interrupt = options.interrupt ?? (message.caller === null || message.caller.kind === AiCallerKind.User);
  return {
    command,
    message,
    reason: options.reason ?? null,
    by: options.by ?? null,
    ref: options.ref ?? null,
    commandId: null,
    interrupt,
  };
}

export class AiSteering {
  private pending: AiSteer[] = [];
  private closed = false;
  private injectWaiters: (() => void)[] = [];

  submit(steer: AiSteer): boolean {
    if (this.closed) {
      return false;
    }
    this.pending.push(steer);
    if (steer.command === AiAgentCommandName.Inject && steer.interrupt) {
      const waiters = this.injectWaiters;
      this.injectWaiters = [];
      waiters.forEach((wake) => wake());
    }
    return true;
  }

  close(): AiSteer[] {
    this.closed = true;
    const left = this.pending;
    this.pending = [];
    return left;
  }

  waitInject(): Promise<void> {
    if (this.pending.some((steer) => steer.command === AiAgentCommandName.Inject && steer.interrupt)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.injectWaiters.push(resolve);
    });
  }

  unannounced(): AiSteer[] {
    return this.pending.filter((steer) => steer.commandId === null);
  }

  has(command: AiAgentCommandName): boolean {
    return this.pending.some((steer) => steer.command === command);
  }

  take(command: AiAgentCommandName): AiSteer[] {
    const taken = this.pending.filter((steer) => steer.command === command);
    this.pending = this.pending.filter((steer) => steer.command !== command);
    return taken;
  }
}
