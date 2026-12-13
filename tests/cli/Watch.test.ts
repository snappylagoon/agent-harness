import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import { EXIT, watch } from "@agent-harness/cli";
import type { Context, Io, WatchEvent } from "@agent-harness/cli";

function context(json: boolean, signal?: AbortSignal): { ctx: Context; out: string[]; notes: string[] } {
  const out: string[] = [];
  const notes: string[] = [];
  const io = { stdout: (t: string) => void out.push(t), signal } as unknown as Io;
  return { ctx: { io, json, note: (t: string) => void notes.push(t) } as unknown as Context, out, notes };
}

async function* events(items: WatchEvent[], then?: unknown): AsyncGenerator<WatchEvent> {
  yield* items;
  if (then !== undefined) {
    throw then;
  }
}

const A: WatchEvent = { cursor: "1", event: { kind: "a" } };
const B: WatchEvent = { cursor: "2", event: { kind: "b" } };
const down = () => new AgentError({ code: "network_error", message: "socket closed" });

describe("watch", () => {
  test("--json prints one {cursor,event} line per event; a clean end exits 0", async () => {
    const { ctx, out } = context(true);
    expect(await watch(ctx, events([A, B]))).toBe(EXIT.ok);
    expect(out.map((l) => JSON.parse(l))).toEqual([A, B]);
  });

  test("human lines use the formatter, the default is compact JSON", async () => {
    const shown = context(false);
    await watch(shown.ctx, events([A]), { human: (e) => `got ${(e as { kind: string }).kind}` });
    expect(shown.out).toEqual(["got a\n"]);
    const plain = context(false);
    await watch(plain.ctx, events([A]));
    expect(plain.out).toEqual(['{"kind":"a"}\n']);
  });

  test("a stop condition ends the watch with 0 after printing the event", async () => {
    const { ctx, out } = context(false);
    expect(await watch(ctx, events([A, B]), { stopWhen: (_e, count) => count === 1 })).toBe(EXIT.ok);
    expect(out).toHaveLength(1);
  });

  test("Ctrl+C ends a stream that is waiting with 130", async () => {
    const controller = new AbortController();
    const { ctx } = context(false, controller.signal);
    const waiting = (async function* (): AsyncGenerator<WatchEvent> {
      await new Promise(() => undefined);
      yield A;
    })();
    setTimeout(() => controller.abort(), 10);
    expect(await watch(ctx, waiting)).toBe(EXIT.interrupted);
  });

  test("a timeout ends a quiet stream with 0", async () => {
    const { ctx } = context(false);
    const waiting = (async function* (): AsyncGenerator<WatchEvent> {
      await new Promise(() => undefined);
      yield A;
    })();
    expect(await watch(ctx, waiting, { timeoutMs: 10 })).toBe(EXIT.ok);
  });

  test("a network failure exits 3 with a note; another error is thrown", async () => {
    const { ctx, notes } = context(false);
    expect(await watch(ctx, events([A], down()))).toBe(EXIT.network);
    expect(notes[0]).toContain("socket closed");
    await expect(watch(context(false).ctx, events([], new AgentError({ code: "turn_not_found", message: "gone" })))).rejects.toThrow("gone");
  });

  test("a factory reconnects from the last cursor and notes it", async () => {
    const { ctx, out, notes } = context(false);
    const cursors: (string | null)[] = [];
    const open = (cursor: string | null) => {
      cursors.push(cursor);
      return cursors.length === 1 ? events([A], down()) : events([B]);
    };
    expect(await watch(ctx, open, { reconnectAttempts: 1, onReconnect: "reconnecting..." })).toBe(EXIT.ok);
    expect(cursors).toEqual([null, "1"]);
    expect(notes).toEqual(["reconnecting..."]);
    expect(out).toHaveLength(2);
  });
});
