import type { AiCaller } from "@agent-harness/core";
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { canViewSession } from "@agent-harness/host";
import type { DomainChange, IHost } from "@agent-harness/host";
import { METHODS, toWire, WireErrorCode } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";

import { jsonable } from "./Encode";
import { ApiError } from "./Errors";

export type StreamItem = {
  readonly cursor: string;
  readonly event: unknown;
  readonly end?: boolean;
  readonly lagged?: boolean;
};

/** The most events one `host.events` stream holds for a slow consumer; beyond it the oldest is dropped and the next item is `lagged`. */
export const HOST_EVENTS_CAP = 1_000;

export async function* hostEvents(host: IHost, signal: AbortSignal | undefined): AsyncGenerator<StreamItem, void, undefined> {
  const buffer: unknown[] = [];
  let lagged = false;
  const stopCounter = registerCounter(CounterName.HostEventsBuffered, () => buffer.length);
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
    if (buffer.length >= HOST_EVENTS_CAP) {
      buffer.shift();
      lagged = true;
    }
    buffer.push(wire);
    wake?.();
  });
  try {
    while (signal?.aborted !== true) {
      const next = buffer.shift();
      if (next !== undefined) {
        const behind = lagged;
        lagged = false;
        yield { cursor: String(await (await host.bus()).head()), event: next, ...(behind ? { lagged: true } : {}) };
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
    stopCounter();
  }
}


export async function canSee(host: IHost, caller: AiCaller, sessionId: string): Promise<boolean> {
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session !== null && (await canViewSession(host, env, caller, session));
  });
}

export function wireEvent(method: string, value: unknown): unknown {
  const def = (METHODS as unknown as Record<string, MethodDef>)[method]!;
  const checked = def.stream!.event.safeParse(toWire(def.stream!.event, jsonable(value)));
  if (!checked.success) {
    console.error(`api: ${method} produced an event its schema refuses: ${checked.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
    return null;
  }
  return checked.data;
}

export function parseAfter(after: unknown, options: { readonly zero?: boolean } = {}): number | undefined {
  if (after === undefined || after === "") {
    return undefined;
  }
  if (typeof after !== "string" || !(options.zero === true ? /^(0|[1-9][0-9]{0,15})$/ : /^[1-9][0-9]{0,15}$/).test(after)) {
    throw new ApiError(WireErrorCode.InvalidParams, "`after` is the seq of an event, a positive integer as a string", { after });
  }
  return Number(after);
}

export function changeItem(method: string, event: unknown, change: { readonly seq: number }): StreamItem | null {
  const wire = wireEvent(method, event);
  return wire === null ? null : { cursor: String(change.seq), event: wire };
}

export function snapshotItem(method: string, event: unknown, head: number): StreamItem | null {
  const wire = wireEvent(method, event);
  return wire === null ? null : { cursor: String(head), event: wire };
}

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
