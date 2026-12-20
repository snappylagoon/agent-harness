import { main } from "@agent-harness/cli";
import type { Io } from "@agent-harness/cli";
import { createFakeLocal } from "@agent-harness/client-sdk/testing";
import type { FakeLocal, Script, StreamScript } from "@agent-harness/client-sdk/testing";
import type { AiClient } from "@agent-harness/client-sdk";


export type Ran = { readonly code: number; readonly out: string; readonly err: string; readonly fake: FakeLocal; readonly json: () => unknown };

export type RunOptions = {
  readonly stdin?: readonly string[];
  readonly env?: Record<string, string>;
  readonly script?: Script;
  readonly streams?: StreamScript;
  readonly real?: boolean;
  readonly ai?: AiClient;
  readonly signal?: AbortSignal;
  readonly stdoutIsTty?: boolean;
  readonly interrupt?: { readonly signal: AbortSignal; rearm(): void };
  readonly stdinStream?: AsyncIterable<Uint8Array>;
  readonly onStdout?: (text: string) => void;
  readonly interactive?: boolean;
};

export const feed = (seq: number, e: Record<string, unknown>): { cursor: string; event: Record<string, unknown> } => ({
  cursor: String(seq),
  event: { v: 1, c: "commit", e: { seq, ...e } },
});

export async function cli(argv: readonly string[], options: RunOptions = {}): Promise<Ran> {
  const fake = createFakeLocal(options.script ?? {}, options.streams ?? {});
  const lines = [...(options.stdin ?? [])];
  let out = "";
  let err = "";
  const io: Io = {
    stdout: (text) => {
      out += text;
      options.onStdout?.(text);
    },
    ...(options.stdinStream === undefined ? {} : { stdin: options.stdinStream }),
    stderr: (text) => void (err += text),
    readLine: async (prompt) => {
      if (prompt !== undefined) {
        err += prompt;
      }
      return lines.shift() ?? null;
    },
    readAll: async () => (lines.length === 0 ? null : lines.splice(0).join("\n")),
    env: { AGENT_HARNESS_CONFIG: "/nonexistent/agha-test-config.json", ...options.env },
    platform: "linux",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.stdoutIsTty === undefined ? {} : { stdoutIsTty: options.stdoutIsTty }),
    interactive: options.interactive === true,
    ...(options.real === true ? {} : { connect: async () => ({ client: fake.client, ...(options.ai === undefined ? {} : { ai: options.ai }), close: async () => undefined }) }),
  };
  const { interrupt } = options;
  if (interrupt !== undefined) {
    Object.defineProperty(io, "signal", { get: () => interrupt.signal, enumerable: true });
    io.rearm = () => interrupt.rearm();
  }
  const code = await main(argv, io);
  return { code, out, err, fake, json: () => JSON.parse(out) };
}

export const SERVER = ["--url", "http://harness.test", "--token", "agha_test_token_0123456789"] as const;
