import type { AiCaller } from "@agent-harness/core";

import { EventType, matchTopic } from "@agent-harness/event-bus";
import { WireErrorCode, eventTypeScope } from "@agent-harness/protocol";

import { scopeAllows } from "./Auth";
import { ApiError } from "./Errors";
import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { parseAfter, wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";


const METHOD = "events.subscribe";

const KNOWN_TYPES: readonly string[] = Object.values(EventType);

export function requireEventScopes(c: Pick<CallContext, "caller">, types: readonly string[]): void {
  for (const pattern of types) {
    const matched = KNOWN_TYPES.filter((type) => matchTopic(pattern, type));
    for (const type of matched.length > 0 ? matched : [pattern]) {
      const required = eventTypeScope(type);
      if (!scopeAllows(c.caller.scopes, required)) {
        throw new ApiError(WireErrorCode.ForbiddenScope, `this token lacks the scope ${required} for the event type ${pattern}`, { required });
      }
    }
  }
}

export async function* subscribeEvents(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  requireEventScopes(c, p["types"] as string[]);
  const caller: AiCaller = c.caller.caller;
  const after = parseAfter(p["after"], { zero: true });
  const from = after ?? (await (await c.host.bus()).head());
  for await (const entry of c.host.events({ caller, types: p["types"] as string[], after: from, ...(c.signal === undefined ? {} : { signal: c.signal }) })) {
    if (c.signal?.aborted === true) {
      return;
    }
    const wire = wireEvent(METHOD, entry);
    if (wire !== null) {
      yield { cursor: String("kind" in entry ? entry.head : entry.seq), event: wire };
    }
  }
}
