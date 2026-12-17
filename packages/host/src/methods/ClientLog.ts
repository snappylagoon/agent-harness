/** `client.log`: the app's slow and failed events, written to the host log as `client_event` (docs/LOGGING.md). Ids, names and numbers only. */

import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import type { AiCaller } from "@agent-harness/core";
import { ClientEventKind } from "@agent-harness/protocol";

export type ClientLogEvent = {
  readonly kind: ClientEventKind;
  readonly name?: string;
  readonly message?: string;
  readonly ms?: number;
  readonly status?: number;
};
export type ClientLogInput = { readonly caller: AiCaller; readonly events: readonly ClientLogEvent[] };

/** Write each event; a long task or slow call is a warning, an error or failed call an error. Returns how many were written. */
export function logClientEvents(input: ClientLogInput): number {
  for (const { kind, ...rest } of input.events) {
    const level = kind === ClientEventKind.ResizeProbe ? HostLogLevel.Info : undefined;
    const slow = kind === ClientEventKind.LongTask || kind === ClientEventKind.SlowFetch;
    hostLog(level ?? (slow ? HostLogLevel.Warn : HostLogLevel.Error), HostLogKind.ClientEvent, { source: "app", callerId: input.caller.id, event: kind, ...rest });
  }
  return input.events.length;
}
