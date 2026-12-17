import { main } from "@agent-harness/cli";
import type { Io } from "@agent-harness/cli";
import { createFakeLocal } from "@agent-harness/client-sdk/testing";
import type { FakeLocal, Script, StreamScript } from "@agent-harness/client-sdk/testing";
import type { AiClient } from "@agent-harness/client-sdk";

// The program as a function over a fake client: standard input is a list of lines, output is captured, and the connection is the
// SDK's in-memory fake. A command's output and exit code are what a person or a script would see.

export type Ran = { readonly code: number; readonly out: string; readonly err: string; readonly fake: FakeLocal; readonly json: () => unknown };

export type RunOptions = {
  /** Lines of standard input, in order. */
  readonly stdin?: readonly string[];
  readonly env?: Record<string, string>;
  readonly script?: Script;
  readonly streams?: StreamScript;
  /** Use the real connection (the settings decide) instead of the fake. */
  readonly real?: boolean;
  /** The model API client of the connection (none: the connection has no server for it). */
  readonly ai?: AiClient;
  /** Fires like Ctrl+C. */
  readonly signal?: AbortSignal;
  /** Standard output is a terminal. */
  readonly stdoutIsTty?: boolean;
  /** Ctrl+C as `processIo` gets it: the current signal, and a fresh one after `rearm` (what `chat` calls once it canceled a turn). */
  readonly interrupt?: { readonly signal: AbortSignal; rearm(): void };
  /** Standard input as a byte stream (`acp`). */
  readonly stdinStream?: AsyncIterable<Uint8Array>;
  /** Sees every write to standard output as it happens (`acp`: the editor reads frames live). */
  readonly onStdout?: (text: string) => void;
  /** Standard input is a terminal (the default is not: a script). */
  readonly interactive?: boolean;
};

/** A feed line as the server sends it. */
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
    // a config file of the machine must never leak into a test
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

/** The `--url`/`--token` every test passes so the program thinks it has a server. */
export const SERVER = ["--url", "http://harness.test", "--token", "agha_test_token_0123456789"] as const;
