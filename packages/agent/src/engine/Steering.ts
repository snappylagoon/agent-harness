/**
 * Steering: a message that changes a turn in flight.
 *
 * Two commands carry a message. **`inject`** adds to what the run is doing: the message is appended, as a `user` message,
 * **before the next model call**, when no tool batch is open (a `tool_use` needs its result before anything else is said,
 * so an inject waits for the batch to resolve). An answer the model gives while an inject waits is never final: the node
 * that answered goes again, with the inject said first, so the turn takes it even when it would have ended on that answer
 * (one with no tools at all, otherwise, would never apply one). **`redirect`** changes the goal: at the next boundary
 * (after the node that is running) the run's open calls are abandoned (answered with an error result, as the closer
 * answers them), the message is appended, and the graph goes back to its entry. Work already dispatched is not recalled.
 *
 * Both are *requests*, applied at a boundary and never in the middle of a model call or between a dispatch and the record
 * of it. The loop announces them as `control.accepted` (when a gate first sees them) and `control.applied` (when the
 * transcript has the message), or `control.rejected` when the turn ended first, and each carries `by` (who steered) and
 * `ref` (the host's own reference for the request, so a host can tell which of its requests became which message). A steer
 * is appended, never inserted: the cache prefix survives.
 *
 * `AiSteering` is the inbox, owned by the run and read by the graph; `AiAgentRun.inject` and `AiAgentRun.redirect` are
 * the way in.
 */

import type { AiMessage } from "@agent-harness/core/Messages";
import type { AiAgentCommandName } from "../events/Kinds";

export type AiSteer = {
  /** `inject` or `redirect`. */
  command: AiAgentCommandName;
  message: AiMessage;
  /** A redirect's why. */
  reason: string | null;
  /** Who steered. */
  by: string | null;
  /** The host's reference for this request. */
  ref: string | null;
  /** Drawn when a gate first announces it. */
  commandId: string | null;
};

/** A steer from its parts: everything but the command and the message is left out until a gate or the host sets it. */
export function aiSteer(
  command: AiAgentCommandName,
  message: AiMessage,
  options: { reason?: string | null; by?: string | null; ref?: string | null } = {},
): AiSteer {
  return {
    command,
    message,
    reason: options.reason ?? null,
    by: options.by ?? null,
    ref: options.ref ?? null,
    commandId: null,
  };
}

export class AiSteering {
  private pending: AiSteer[] = [];
  private closed = false;

  /** Take a steer, to be applied at the next boundary. `false` once the run has ended: nothing is left to steer. */
  submit(steer: AiSteer): boolean {
    if (this.closed) {
      return false;
    }
    this.pending.push(steer);
    return true;
  }

  /** The run ended: what was never applied, for the graph to reject. */
  close(): AiSteer[] {
    this.closed = true;
    const left = this.pending;
    this.pending = [];
    return left;
  }

  unannounced(): AiSteer[] {
    return this.pending.filter((steer) => steer.commandId === null);
  }

  has(command: AiAgentCommandName): boolean {
    return this.pending.some((steer) => steer.command === command);
  }

  /** The pending steers of `command`, in the order they came: now applied, so no longer pending. */
  take(command: AiAgentCommandName): AiSteer[] {
    const taken = this.pending.filter((steer) => steer.command === command);
    this.pending = this.pending.filter((steer) => steer.command !== command);
    return taken;
  }
}
