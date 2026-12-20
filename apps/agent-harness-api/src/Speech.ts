import { SpeechEventKind } from "@agent-harness/core";

import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";
import { parseAfter } from "./Streams";


export async function* followSpeech(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const after = parseAfter(p["after"]);
  const events = c.host.speechFollow({ caller: c.caller.caller, sessionId: p["sessionId"] as string, ...(after === undefined ? {} : { after }), ...(c.signal === undefined ? {} : { signal: c.signal }) });
  try {
    for await (const item of events) {
      const event = wireEvent("speech.follow", item.event);
      if (event !== null) {
        yield { cursor: String(item.seq), event, ...(item.event.kind === SpeechEventKind.Ended ? { end: true } : {}) };
      }
    }
  } finally {
    await events.return(undefined).catch(() => undefined);
  }
}
