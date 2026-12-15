import type { AiCaller } from "@agent-harness/core";
import { canViewSession } from "@agent-harness/host";
import type { DomainChange, IHost } from "@agent-harness/host";
import { METHODS, toWire, WireErrorCode } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";

import { jsonable } from "./Encode";
import { ApiError } from "./Errors";

/** One notification of a subscription: the cursor to resume after, and the event as the method's `stream.event` shapes it. */
export type StreamItem = {
  readonly cursor: string;
  readonly event: unknown;
  /** The last one: the transport closes the subscription after it (`closed: ended`). */
  readonly end?: boolean;
  /** The reader fell behind (a terminal): the transport closes the subscription with `closed: lagged` and `cursor`, and sends no event. */
  readonly lagged?: boolean;
};

/**
 * The loop ticks of the host (`ran`, `failed`); the audit events of the auth seam are not part of it. Ends when `signal` aborts.
 * Ticks are not stored: the cursor of an item is the bus head when it was seen, and it is not replayable. The ticks wait for the
 * reader (a plain queue of small items, bounded by the loops' own pace); nothing is dropped silently.
 */
export async function* hostEvents(host: IHost, signal: AbortSignal | undefined): AsyncGenerator<StreamItem, void, undefined> {
  const buffer: unknown[] = [];
  let wake: (() => void) | null = null;
  const off = host.onEvent((event) => {
    if (event.kind === "audit" || event.kind === "note_skipped") {
      return;
    }
    const base = { kind: event.kind, loop: event.loop };
    const body = event.kind === "ran" ? { ...base, result: jsonable(event.result) } : { ...base, error: { message: event.error instanceof Error ? event.error.message : String(event.error) } };
    const wire = wireEvent("host.events", body);
    if (wire === null) {
      return;
    }
    buffer.push(wire);
    wake?.();
  });
  try {
    while (signal?.aborted !== true) {
      const next = buffer.shift();
      if (next !== undefined) {
        yield { cursor: String(await (await host.bus()).head()), event: next };
        continue;
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          signal?.removeEventListener("abort", done);
          resolve();
        };
        wake = done;
        signal?.addEventListener("abort", done, { once: true });
      });
      wake = null;
    }
  } finally {
    off();
  }
}

// ── the watch subscriptions ──────────────────────────────────────────────────────────────────────────────────────────
// `host.changes` tells every listener every change of the host's stores: it carries no view check. Each subscriber's own caller is
// checked per event (`canSee`), so a change of a session the caller may not view never reaches the socket.

/** Whether the caller may view the session now (the access policy decides; a session that is gone is not visible). */
export async function canSee(host: IHost, caller: AiCaller, sessionId: string): Promise<boolean> {
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session !== null && (await canViewSession(host, env, caller, session));
  });
}

/** An event as the method's `stream.event` spells it; null (logged) when it does not fit, so one odd change never ends a subscription. */
export function wireEvent(method: string, value: unknown): unknown {
  const def = (METHODS as unknown as Record<string, MethodDef>)[method]!;
  const checked = def.stream!.event.safeParse(toWire(def.stream!.event, jsonable(value)));
  if (!checked.success) {
    console.error(`api: ${method} produced an event its schema refuses: ${checked.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
    return null;
  }
  return checked.data;
}

/**
 * `after` of a watch: a seq (a positive integer as a string); undefined when absent. Anything else (an old `<iso>|<id>` cursor too) is `invalid_params`.
 * `zero` also takes "0" (the start of the log): `events.subscribe` does, because the head of an empty log is 0 and a client resumes after the head it read.
 */
export function parseAfter(after: unknown, options: { readonly zero?: boolean } = {}): number | undefined {
  if (after === undefined || after === "") {
    return undefined;
  }
  if (typeof after !== "string" || !(options.zero === true ? /^(0|[1-9][0-9]{0,15})$/ : /^[1-9][0-9]{0,15}$/).test(after)) {
    throw new ApiError(WireErrorCode.InvalidParams, "`after` is the seq of an event, a positive integer as a string", { after });
  }
  return Number(after);
}

/** The item of a change: the cursor is the change's own seq. Null (logged) when the event does not fit its schema. */
export function changeItem(method: string, event: unknown, change: { readonly seq: number }): StreamItem | null {
  const wire = wireEvent(method, event);
  return wire === null ? null : { cursor: String(change.seq), event: wire };
}

/** An item of the snapshot sent before the live changes: its cursor is the bus head the snapshot was read after. */
export function snapshotItem(method: string, event: unknown, head: number): StreamItem | null {
  const wire = wireEvent(method, event);
  return wire === null ? null : { cursor: String(head), event: wire };
}

/**
 * The changes of the host in order, as the items `pick` makes of them (null: not for this subscriber), over `host.changes`: a
 * subscriber reads the log at its own pace, so a slow one loses nothing. With `after` the matching events after it are replayed, then
 * live. Without it, the bus head is read FIRST, then `snapshot(head)` (its items come first), then the changes after that head: nothing
 * between the snapshot and the live part is lost. `snapshot(null)` is called when `after` is given (to check the subject; its
 * items are not sent). A bus gap becomes one item `{ kind: "gap", floor, head }`. Ends when `signal` aborts.
 */
export async function* changeStream(
  host: IHost,
  signal: AbortSignal | undefined,
  method: string,
  after: number | undefined,
  snapshot: (head: number | null) => Promise<readonly (StreamItem | null)[]>,
  pick: (change: DomainChange) => Promise<StreamItem | null>,
): AsyncGenerator<StreamItem, void, undefined> {
  let from = after;
  if (after === undefined) {
    const head = await (await host.bus()).head();
    for (const entry of await snapshot(head)) {
      if (entry !== null) {
        yield entry;
      }
    }
    from = head;
  } else {
    await snapshot(null);
  }
  for await (const entry of host.changes({ after: from ?? 0, ...(signal === undefined ? {} : { signal }) })) {
    if (signal?.aborted === true) {
      return;
    }
    if (entry.kind === "gap") {
      const gap = snapshotItem(method, { kind: "gap", floor: entry.floor, head: entry.head }, entry.head);
      if (gap !== null) {
        yield gap;
      }
      continue;
    }
    const picked = await pick(entry).catch(() => null);
    if (picked !== null) {
      yield picked;
    }
  }
}
