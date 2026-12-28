import { useEffect, useRef } from "react";

import { useClient } from "../../client/ClientProvider";
import { startTerminalStream, type TerminalStream } from "./TerminalStream";
import { detectWindowsPty, getTermFactory, type TermHandle } from "./Xterm";

/** A terminal drawn where the person is, for a page with no terminal dock (Settings). `onEnd` fires once it exits or is gone. */
export function InlineTerminal({ terminalId, label, onEnd }: { readonly terminalId: string; readonly label: string; readonly onEnd: () => void }) {
  const client = useClient();
  const mount = useRef<HTMLDivElement>(null);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    let disposed = false;
    let handle: TermHandle | undefined;
    let stream: TerminalStream | undefined;
    void (async () => {
      const made = await getTermFactory()({ windowsPty: await detectWindowsPty() });
      if (disposed || mount.current === null) {
        made.dispose();
        return;
      }
      handle = made;
      made.mount(mount.current);
      const attached = startTerminalStream(client, terminalId, { sink: made, onLive: () => undefined, onExit: () => ended.current(), onGone: () => ended.current() });
      stream = attached;
      made.onData((data) => attached.send(data));
      const size = made.fit();
      attached.resize(size.cols, size.rows, "claim");
      made.focus();
    })();
    return () => {
      disposed = true;
      stream?.stop();
      handle?.dispose();
    };
  }, [client, terminalId]);
  return <div ref={mount} role="group" aria-label={label} data-slot="inline-terminal" className="mx-3 mb-2 h-56 overflow-hidden rounded-md border bg-(--code-block-background) p-1" />;
}
