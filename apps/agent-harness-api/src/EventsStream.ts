import type { AiCaller } from "@agent-harness/core";

import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { parseAfter, wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";

// `events.subscribe`: the stored events of the bus whose type matches a pattern, the caller's own view of them (the host checks each event's
// session per subscriber). Every item's cursor is the real seq of its event, never "". With `after` the missed events are replayed, then live;
// without it the head is read first and the stream is live from there. A bus gap is one item `{ kind: "gap", floor, head }` with the head as cursor.

const METHOD = "events.subscribe";

export async function* subscribeEvents(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const caller: AiCaller = c.caller.caller;
  const after = parseAfter(p["after"], { zero: true });
  const from = after ?? (await (await c.host.bus()).head());
  for await (const entry of c.host.events({ caller, types: p["types"] as string[], after: from, ...(c.signal === undefined ? {} : { signal: c.signal }) })) {
    if (c.signal?.aborted === true) {
      return;
    }
    // a `BusEvent` and a `BusGap` already have the wire spelling (every field is one word)
    const wire = wireEvent(METHOD, entry);
    if (wire !== null) {
      yield { cursor: String("kind" in entry ? entry.head : entry.seq), event: wire };
    }
  }
}
