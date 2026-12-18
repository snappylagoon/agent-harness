import { describe, expect, it } from "bun:test";
import { FrameErrorKind, NdjsonFramer, serializeMessage, type FrameEvent } from "../../packages/acp/src";

const req = (id: number, method = "m") => JSON.stringify({ jsonrpc: "2.0", id, method });

function run(chunks: string[]): FrameEvent[] {
  const f = new NdjsonFramer();
  return chunks.flatMap((c) => f.push(c));
}
const kinds = (evs: FrameEvent[]) => evs.map((e) => (e.ok ? "ok" : e.error.kind));

describe("ndjson framer", () => {
  const table: [string, string[], ("ok" | FrameErrorKind)[]][] = [
    ["one frame", [`${req(1)}\n`], ["ok"]],
    ["frame split across chunks", [req(1).slice(0, 7), `${req(1).slice(7)}\n`], ["ok"]],
    ["several frames in one chunk", [`${req(1)}\n${req(2)}\n${req(3)}\n`], ["ok", "ok", "ok"]],
    ["CRLF line ends", [`${req(1)}\r\n${req(2)}\r\n`], ["ok", "ok"]],
    ["empty and blank lines", [`\n   \n${req(1)}\n\n`], ["ok"]],
    ["no newline yet", [req(1)], []],
    ["bad JSON then a good frame", [`{nope\n${req(2)}\n`], [FrameErrorKind.Parse, "ok"]],
    ["non-object frames", [`42\n"x"\nnull\n`], [FrameErrorKind.NotObject, FrameErrorKind.NotObject, FrameErrorKind.NotObject]],
    ["batch", [`[${req(1)},${req(2)}]\n`], [FrameErrorKind.Batch]],
    ["wrong version", [`{"jsonrpc":"1.0","id":1,"method":"m"}\n`], [FrameErrorKind.InvalidMessage]],
    ["response with result and error", [`{"jsonrpc":"2.0","id":1,"result":1,"error":{"code":1,"message":"x"}}\n`], [FrameErrorKind.InvalidMessage]],
    ["boolean id", [`{"jsonrpc":"2.0","id":true,"method":"m"}\n`], [FrameErrorKind.InvalidMessage]],
  ];
  for (const [name, chunks, expected] of table) {
    it(name, () => expect(kinds(run(chunks))).toEqual(expected));
  }

  it("keeps unicode and an escaped newline inside a string", () => {
    const message = { jsonrpc: "2.0" as const, method: "m", params: { text: "line1\nline2 \u2028 héllo 🙂" } };
    const line = serializeMessage(message);
    expect(line.includes("\n")).toBe(false);
    const [ev] = run([`${line}\n`]);
    expect(ev?.ok && ev.message).toEqual(message);
  });

  it("reads a very long line", () => {
    const big = "x".repeat(2_000_000);
    const [ev] = run([`${JSON.stringify({ jsonrpc: "2.0", method: "m", params: big })}\n`]);
    expect(ev?.ok && (ev.message as { params: string }).params.length).toBe(big.length);
  });

  it("reports the pending partial frame", () => {
    const f = new NdjsonFramer();
    f.push('{"jsonrpc"');
    expect(f.pending()).toBe('{"jsonrpc"');
  });
});

describe("ndjson framer: a peer that omits the jsonrpc member", () => {
  const table: [string, string, boolean, "ok" | FrameErrorKind][] = [
    ["strict: missing header refused", `{"id":1,"method":"m"}\n`, false, FrameErrorKind.InvalidMessage],
    ["lenient: missing header read", `{"id":1,"method":"m"}\n`, true, "ok"],
    ["lenient: a response without it", `{"id":1,"result":{}}\n`, true, "ok"],
    ["lenient: a wrong version is still refused", `{"jsonrpc":"1.0","id":1,"method":"m"}\n`, true, FrameErrorKind.InvalidMessage],
  ];
  for (const [name, line, headerOptional, expected] of table) {
    it(name, () => expect(kinds(new NdjsonFramer({ headerOptional }).push(line))).toEqual([expected]));
  }
});
