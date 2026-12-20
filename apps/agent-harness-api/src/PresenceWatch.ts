import type { CallContext } from "./Context";
import type { Params } from "./Bindings";
import { wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";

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
