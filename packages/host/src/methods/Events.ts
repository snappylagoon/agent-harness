/**
 * The event log for a client (`events.subscribe`, `events.read`): the stored events of the bus whose type matches a topic pattern. The bus tells
 * everybody everything, so each subscriber's own caller is checked per event: an event that names a session is delivered only when the caller may
 * view that session (a `session.deleted` event is always delivered: the session is gone and the event carries only ids, as `sessions.watch` does);
 * an event with no session (`ui_plugin.*`, `plugin.*`, `notification.*`, `external.*`) goes to any caller.
 */

import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent, BusGap } from "@agent-harness/event-bus";
import type { OpsHost } from "./Context";

export type ReadEventsInput = { readonly caller: AiCaller; readonly types: readonly string[]; readonly after?: number; readonly limit?: number };
export type ReadEventsOutput = { readonly events: readonly BusEvent[]; readonly floor: number; readonly head: number };
export type EventsOptions = { readonly caller: AiCaller; readonly types: readonly string[]; readonly after?: number; readonly signal?: AbortSignal };

const MAX_PAGE = 500;

/** Whether the caller may be told this event (see the file comment). */
export async function mayReceive(host: OpsHost, caller: AiCaller, event: BusEvent): Promise<boolean> {
  const sessionId = event.data["session_id"];
  if (event.type === EventType.SessionDeleted || typeof sessionId !== "string" || sessionId === "") {
    return true;
  }
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session !== null && env.access.canView(caller, session);
  });
}

/** A page of the caller's events after `after` (0: from the floor): at most `limit`, scanning on when the caller may not see a whole page. */
export async function readEventsOf(host: OpsHost, bus: Bus, input: ReadEventsInput): Promise<ReadEventsOutput> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), MAX_PAGE);
  const events: BusEvent[] = [];
  let cursor = input.after ?? 0;
  let floor = 0;
  let head = 0;
  for (;;) {
    const page = await bus.read([...input.types], cursor, limit);
    floor = page.floor;
    head = page.head;
    for (const event of page.events) {
      cursor = event.seq;
      if (await mayReceive(host, input.caller, event)) {
        events.push(event);
        if (events.length >= limit) {
          return { events, floor, head };
        }
      }
    }
    if (page.events.length < limit) {
      return { events, floor, head };
    }
  }
}

/** The caller's events after `options.after` (a gap first when it is older than the bus keeps), then the live ones, until the signal aborts. */
export async function* eventsView(host: OpsHost, bus: Bus, options: EventsOptions): AsyncGenerator<BusEvent | BusGap, void, undefined> {
  for await (const item of bus.subscribe([...options.types], { ...(options.after === undefined ? {} : { after: options.after }), ...(options.signal === undefined ? {} : { signal: options.signal }) })) {
    if ("kind" in item && item.kind === "gap") {
      yield item;
    } else if (await mayReceive(host, options.caller, item as BusEvent)) {
      yield item as BusEvent;
    }
  }
}
