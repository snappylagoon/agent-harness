import { WireErrorCode } from "@agent-harness/protocol";
import type { DetectedShell } from "@agent-harness/host";

import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { ApiError } from "./Errors";
import { wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";
import { parseAfter } from "./Streams";

// The terminals of the host as the wire has them (docs/PROTOCOL.md, "Terminals"): the stream of one terminal and the watch over the set.

/** A byte offset (`after` of `terminals.attach`): a non-negative integer as a string. */
export function offsetOfCursor(after: unknown): number | undefined {
  if (after === undefined || after === "") {
    return undefined;
  }
  if (typeof after !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(after)) {
    throw new ApiError(WireErrorCode.InvalidParams, "`after` is a byte offset, a non-negative integer as a string", { after });
  }
  return Number(after);
}

/** `terminals.attach`: the output of one terminal. A reader that fell behind ends with a `lagged` item (the transport closes it with `closed.reason: lagged`). */
export async function* attachTerminal(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const after = offsetOfCursor(p["after"]);
  const events = c.host.attachTerminal({ caller: c.caller.caller, id: p["id"] as string, ...(after === undefined ? {} : { after }), ...(p["restore"] === undefined ? {} : { restore: p["restore"] as "tail" | "none" }), ...(c.signal === undefined ? {} : { signal: c.signal }) });
  try {
    for await (const item of events) {
      if (item.lagged === true) {
        yield { cursor: item.cursor, event: null, lagged: true };
        return;
      }
      const event = wireEvent("terminals.attach", item.event);
      if (event !== null) {
        yield { cursor: item.cursor, event, ...(item.end === true ? { end: true } : {}) };
      }
    }
  } finally {
    await events.return(undefined).catch(() => undefined);
  }
}

/** `terminals.watch`: created, updated and closed terminals; the current ones first. */
export async function* watchTerminals(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const after = parseAfter(p["after"]);
  const events = c.host.watchTerminals({ caller: c.caller.caller, ...(p["sessionId"] === undefined ? {} : { sessionId: p["sessionId"] as string }), ...(after === undefined ? {} : { after }), ...(c.signal === undefined ? {} : { signal: c.signal }) });
  try {
    for await (const item of events) {
      const event = wireEvent("terminals.watch", item.event);
      if (event !== null) {
        yield { cursor: item.cursor, event };
      }
    }
  } finally {
    await events.return(undefined).catch(() => undefined);
  }
}

/** A detected shell as the wire's `TerminalShell`. */
export const shellView = (shell: DetectedShell) => ({ id: shell.id, kind: shell.kind, label: shell.label, executable: shell.executable, args: [...shell.args] });
