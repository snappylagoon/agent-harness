import type { AcpDuplex } from "@agent-harness/acp";

import type { RunOptions } from "./Support";

export function acpRun(editor: AcpDuplex): { readonly options: Pick<RunOptions, "stdinStream" | "onStdout"> } {
  const queue: Uint8Array[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const encoder = new TextEncoder();
  editor.onData((chunk) => {
    queue.push(encoder.encode(chunk));
    wake?.();
  });
  editor.onClose(() => {
    ended = true;
    wake?.();
  });
  async function* stdin(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
      } else if (ended) {
        return;
      } else {
        await new Promise<void>((resolve) => void (wake = resolve));
      }
    }
  }
  return {
    options: {
      stdinStream: stdin(),
      onStdout: (text) => {
        if (!ended) {
          editor.write(text.replace(/\n$/, ""));
        }
      },
    },
  };
}
