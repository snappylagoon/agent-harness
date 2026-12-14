import type { CallContext } from "./Context";
import type { Params } from "./Bindings";
import { wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";

/**
 * `presence.watch`: who looks at or types in one session, as a snapshot and then the whole list after each change. Presence lives in memory
 * and is never on the bus, so there is no log position: the cursor counts the items of this subscription and nothing replays (a reconnect
 * gets a new snapshot). The host checks that the caller may view the session, again per change, and unsubscribes when the stream ends.
 */
export async function* watchPresence(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  let count = 0;
  for await (const item of c.host.watchPresence({ caller: c.caller.caller, sessionId: p["sessionId"] as string, signal: c.signal })) {
    const event = wireEvent("presence.watch", item);
    if (event === null) {
      continue;
    }
    yield { cursor: String(++count), event };
  }
}
