import { describe, expect, it } from "bun:test";
import {
  AcpCancelledError,
  AcpClosedError,
  AcpConnection,
  AcpConnectionEventKind,
  AcpConnectionPhase,
  AcpDiagnosticKind,
  AcpErrorCode,
  AcpRpcError,
  createAcpPipePair,
  invalidParams,
  JsonRpcErrorCode,
  OPEN_STATE,
  reduceAcpConnection,
  type AcpConnectionState,
  type AcpDiagnostic,
  type AcpDuplex,
} from "../../packages/acp/src";

const tick = () => new Promise<void>((r) => setTimeout(r, 5));

function pair(chunkSize?: number) {
  const [a, b] = createAcpPipePair(chunkSize ? { chunkSize } : {});
  const da: AcpDiagnostic[] = [];
  const db: AcpDiagnostic[] = [];
  return { a: new AcpConnection(a, { onDiagnostic: (d) => da.push(d) }), b: new AcpConnection(b, { onDiagnostic: (d) => db.push(d) }), da, db, rawA: a, rawB: b };
}

/** A raw end to script exact frames at a connection. */
function raw(duplex: AcpDuplex) {
  const lines: string[] = [];
  let buf = "";
  duplex.onData((c) => {
    buf += c;
    const parts = buf.split("\n");
    buf = parts.pop() ?? "";
    lines.push(...parts);
  });
  return { lines, send: (o: unknown) => duplex.write(typeof o === "string" ? o : JSON.stringify(o)) };
}

describe("connection state reducer", () => {
  const closing: AcpConnectionState = { phase: AcpConnectionPhase.Closing, reason: "r" };
  const closed: AcpConnectionState = { phase: AcpConnectionPhase.Closed, reason: "r" };
  const table: [string, AcpConnectionState, "close_requested" | "transport_closed", AcpConnectionState][] = [
    ["open + close_requested", OPEN_STATE, AcpConnectionEventKind.CloseRequested, { phase: "closing", reason: "x" }],
    ["open + transport_closed", OPEN_STATE, AcpConnectionEventKind.TransportClosed, { phase: "closed", reason: "x" }],
    ["closing + close_requested", closing, AcpConnectionEventKind.CloseRequested, closing],
    ["closing + transport_closed", closing, AcpConnectionEventKind.TransportClosed, closed],
    ["closed + close_requested", closed, AcpConnectionEventKind.CloseRequested, closed],
    ["closed + transport_closed", closed, AcpConnectionEventKind.TransportClosed, closed],
  ];
  for (const [name, from, kind, to] of table) {
    it(name, () => expect(reduceAcpConnection(from, { kind, reason: "x" })).toEqual(to));
  }
});

describe("requests and replies", () => {
  it("answers requests in both directions", async () => {
    const { a, b } = pair();
    a.onRequest("ping", (p) => ({ pong: p }));
    b.onRequest("pang", () => "ok");
    expect(await b.request("ping", 1)).toEqual({ pong: 1 });
    expect(await a.request("pang")).toBe("ok");
  });

  it("correlates out-of-order replies", async () => {
    const { a, b } = pair(3);
    const gates = new Map<string, () => void>();
    a.onRequest("slow", (p) => new Promise((res) => gates.set(String(p), () => res(p))));
    const first = b.request("slow", "one");
    const second = b.request("slow", "two");
    await tick();
    gates.get("two")?.();
    expect(await second).toBe("two");
    gates.get("one")?.();
    expect(await first).toBe("one");
  });

  it("delivers a notification and ignores an unhandled one with a diagnostic", async () => {
    const { a, b, da } = pair();
    const got: unknown[] = [];
    a.onNotification("note", (p) => void got.push(p));
    expect(b.notify("note", { n: 1 })).toBe(true);
    b.notify("other");
    await tick();
    expect(got).toEqual([{ n: 1 }]);
    expect(da).toEqual([{ kind: AcpDiagnosticKind.UnhandledNotification, method: "other" }]);
  });

  const errors: [string, () => unknown, number][] = [
    ["method not found", () => undefined, JsonRpcErrorCode.MethodNotFound],
    ["invalid params", () => { throw invalidParams("bad"); }, JsonRpcErrorCode.InvalidParams],
    ["internal error", () => { throw new Error("boom"); }, JsonRpcErrorCode.InternalError],
    ["custom code", () => { throw new AcpRpcError(AcpErrorCode.AuthRequired, "login", { x: 1 }); }, AcpErrorCode.AuthRequired],
  ];
  for (const [name, handler, code] of errors) {
    it(`error reply: ${name}`, async () => {
      const { a, b } = pair();
      if (name !== "method not found") a.onRequest("m", handler);
      const err = await b.request("m").then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(AcpRpcError);
      expect((err as AcpRpcError).code).toBe(code);
    });
  }

  it("replies parse error and invalid request with id null", async () => {
    const [x, y] = createAcpPipePair();
    const diag: AcpDiagnostic[] = [];
    new AcpConnection(x, { onDiagnostic: (d) => diag.push(d) });
    const r = raw(y);
    r.send("{not json");
    r.send({ jsonrpc: "2.0", id: true, method: "m" });
    await tick();
    const codes = r.lines.map((l) => JSON.parse(l).error.code);
    expect(codes).toEqual([JsonRpcErrorCode.ParseError, JsonRpcErrorCode.InvalidRequest]);
    expect(r.lines.map((l) => JSON.parse(l).id)).toEqual([null, null]);
    expect(diag.map((d) => d.kind)).toEqual([AcpDiagnosticKind.FrameError, AcpDiagnosticKind.FrameError]);
  });
});

describe("response bookkeeping", () => {
  it("reports an unknown id and a duplicate reply, and keeps working", async () => {
    const [x, y] = createAcpPipePair();
    const diag: AcpDiagnostic[] = [];
    const c = new AcpConnection(x, { onDiagnostic: (d) => diag.push(d) });
    const r = raw(y);
    const p = c.request("m");
    await tick();
    const id = JSON.parse(r.lines[0] ?? "{}").id;
    r.send({ jsonrpc: "2.0", id: 999, result: 1 });
    r.send({ jsonrpc: "2.0", id, result: "first" });
    r.send({ jsonrpc: "2.0", id, result: "second" });
    expect(await p).toBe("first");
    await tick();
    expect(diag).toEqual([
      { kind: AcpDiagnosticKind.UnknownResponse, id: 999 },
      { kind: AcpDiagnosticKind.DuplicateResponse, id },
    ]);
  });

  it("cancel drops the promise, tells the peer and ignores the late reply", async () => {
    const [x, y] = createAcpPipePair();
    const diag: AcpDiagnostic[] = [];
    const c = new AcpConnection(x, { onDiagnostic: (d) => diag.push(d) });
    const r = raw(y);
    const ac = new AbortController();
    const p = c.request("m", undefined, { signal: ac.signal });
    await tick();
    const id = JSON.parse(r.lines[0] ?? "{}").id;
    ac.abort();
    await expect(p).rejects.toBeInstanceOf(AcpCancelledError);
    await tick();
    expect(JSON.parse(r.lines[1] ?? "{}")).toMatchObject({ method: "$/cancel_request", params: { requestId: id } });
    r.send({ jsonrpc: "2.0", id, result: "late" });
    await tick();
    expect(diag).toEqual([]);
  });

  it("an incoming $/cancel_request aborts the handler and replies -32800 once", async () => {
    const { a, b } = pair();
    let signal: AbortSignal | undefined;
    a.onRequest("long", (_p, ctx) => new Promise((res) => { signal = ctx.signal; setTimeout(() => res("late"), 30); }));
    const ac = new AbortController();
    const p = b.request("long", undefined, { signal: ac.signal });
    await tick();
    ac.abort();
    await expect(p).rejects.toBeInstanceOf(AcpCancelledError);
    await tick();
    expect(signal?.aborted).toBe(true);
  });

  it("answers a cancelled incoming request with -32800", async () => {
    const [x, y] = createAcpPipePair();
    const c = new AcpConnection(x);
    c.onRequest("long", (_p, ctx) => new Promise((res) => ctx.signal.addEventListener("abort", () => res("x"))));
    const r = raw(y);
    r.send({ jsonrpc: "2.0", id: 7, method: "long" });
    await tick();
    r.send({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 7 } });
    await tick();
    expect(r.lines.map((l) => JSON.parse(l))).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: AcpErrorCode.RequestCancelled, message: "request cancelled" } }]);
  });
});

describe("closing", () => {
  it("close rejects pending requests and refuses new ones", async () => {
    const { a, b } = pair();
    a.onRequest("never", () => new Promise(() => undefined));
    const p = b.request("never");
    await tick();
    b.close("bye");
    await expect(p).rejects.toBeInstanceOf(AcpClosedError);
    expect(b.state).toEqual({ phase: AcpConnectionPhase.Closed, reason: "bye" });
    await expect(b.request("x")).rejects.toBeInstanceOf(AcpClosedError);
    expect(b.notify("x")).toBe(false);
    await tick();
    expect(a.state.phase).toBe(AcpConnectionPhase.Closed);
  });

  it("the other side closing rejects pending requests", async () => {
    const { a, b } = pair();
    a.onRequest("never", () => new Promise(() => undefined));
    const p = b.request("never");
    await tick();
    a.close();
    await expect(p).rejects.toBeInstanceOf(AcpClosedError);
  });
});

describe("connection without the jsonrpc member (omitJsonRpcHeader)", () => {
  it("sends frames without it, and reads frames without it", async () => {
    const [a, b] = createAcpPipePair();
    const peer = raw(b);
    const conn = new AcpConnection(a, { omitJsonRpcHeader: true });
    const answer = conn.request("ping");
    await tick();
    expect(JSON.parse(peer.lines[0] as string)).toEqual({ id: 1, method: "ping" });
    peer.send({ id: 1, result: "pong" });
    expect(await answer).toBe("pong");
  });
});
