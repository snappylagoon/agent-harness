import type { AcpDuplex } from "@agent-harness/acp";
import { runAcpAgent } from "@agent-harness/acp-agent";

import type { Command } from "../Command";
import { UsageError } from "../Args";
import type { Io } from "../Io";
import { VERSION } from "../Version";

export function stdioDuplex(io: Io): AcpDuplex {
  const stdin = io.stdin;
  if (stdin === undefined) {
    throw new UsageError("acp needs standard input (an editor starts it with a pipe)");
  }
  const closeHandlers: Array<() => void> = [];
  let closed = false;
  const notifyClosed = (): void => {
    if (!closed) {
      closed = true;
      closeHandlers.forEach((handler) => handler());
    }
  };
  return {
    write(line) {
      if (closed) {
        throw new Error("standard input is closed");
      }
      io.stdout(`${line}\n`);
    },
    onData(handler) {
      void (async () => {
        const decoder = new TextDecoder();
        try {
          for await (const chunk of stdin) {
            handler(decoder.decode(chunk, { stream: true }));
          }
        } catch {
        }
        notifyClosed();
      })();
    },
    onClose(handler) {
      closeHandlers.push(handler);
      if (closed) {
        queueMicrotask(handler);
      }
    },
    close: notifyClosed,
  };
}

export const acp: Command = {
  path: ["acp"],
  summary: "Run agha as an ACP agent on standard input and output (for editors)",
  usage: "",
  min: 0,
  max: 0,
  flags: [],
  client: true,
  examples: ["agha --local --plugins config/plugins.yaml acp", "AGENT_HARNESS_TOKEN=agha_... agha --url http://127.0.0.1:8787 acp"],
  async run(ctx) {
    return runAcpAgent({
      client: ctx.client,
      duplex: stdioDuplex(ctx.io),
      cwd: process.cwd(),
      env: ctx.io.env,
      ...(ctx.io.signal === undefined ? {} : { signal: ctx.io.signal }),
      note: ctx.note,
      version: VERSION,
    });
  },
};
