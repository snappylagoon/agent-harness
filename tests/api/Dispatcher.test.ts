import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HOST_BINDINGS, HOST_STREAMS, SERVER_VERSION, buildId } from "@agent-harness/api";
import type { ApiCaller } from "@agent-harness/api";
import { OPERATIONS } from "@agent-harness/core";
import { METHODS } from "@agent-harness/protocol";

import { ANN, TOKENS, cleanup, finishedTurn, startServer } from "./Support";
import type { Running } from "./Support";

// The dispatcher is the in-process entry both transports call: these tests call it directly, with no network, on a host with the fake
// provider. What a method means is the host's business (tests/host); here is what the dispatcher adds: scope, params, errors, results.

let running: Running;
const asToken = (token: string): ApiCaller => ({ ...TOKENS[token]!, tokenId: null });
const ann = asToken("agha_ann_secret");
const dispatch = (method: string, params: unknown, caller: ApiCaller | null = ann) => running.server.dispatch({ method, params, caller });

beforeAll(async () => {
  running = await startServer();
});
afterAll(cleanup);

describe("a refusal is a coded value, never a throw", () => {
  const reader = asToken("agha_reader_secret");
  const table: readonly (readonly [label: string, method: string, params: unknown, caller: ApiCaller | null, status: number, code: string])[] = [
    ["no token", "sessions.create", {}, null, 401, "unauthenticated"],
    ["a token without the scope", "sessions.create", {}, reader, 403, "forbidden_scope"],
    ["an unknown method", "sessions.nope", {}, ann, 404, "method_not_found"],
    ["a param the schema does not know", "sessions.create", { colour: "red" }, ann, 400, "invalid_params"],
    ["a param of the wrong type", "history.search", { limit: "ten" }, ann, 400, "invalid_params"],
    ["a session that is not there", "files.list", { session_id: "nope" }, ann, 404, "session_not_found"],
    ["a subscription called as a request", "turns.follow", { session_id: "a", turn_id: "b" }, ann, 405, "method_not_allowed"],
  ];
  test.each(table)("%s", async (_label, method, params, caller, status, code) => {
    const out = await dispatch(method, params, caller);
    expect(out).toMatchObject({ ok: false, status, error: { code } });
  });

  test("a token only narrows: the reader reads what its scopes name and nothing else", async () => {
    const { sessionId } = await finishedTurn(running.host);
    expect(await dispatch("files.list", { session_id: sessionId }, reader)).toMatchObject({ ok: true, data: { items: [] } });
    expect(await dispatch("files.delete", { file_id: "x" }, reader)).toMatchObject({ ok: false, error: { code: "forbidden_scope", details: { required: "files:write" } } });
  });

  test("the access policy still decides: another person's session is not found", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const bob: ApiCaller = { ...TOKENS["agha_bob_secret"]!, tokenId: null };
    expect(await dispatch("files.list", { session_id: sessionId }, bob)).toMatchObject({ ok: false, status: 404 });
  });

  test("the health check needs no token", async () => {
    expect(await dispatch("meta.health", {}, null)).toMatchObject({ ok: true, data: { status: "ok", version: SERVER_VERSION, build_id: buildId() } });
  });
});

describe("every bound method answers a result its schema accepts", () => {
  test("a session, a file, history, memory, configuration and operations", async () => {
    const created = await dispatch("sessions.create", { title: "t", labels: { team: "x" }, idempotency_key: "k1" });
    expect(created).toMatchObject({ ok: true, status: 201, data: { created: true, session: { title: "t", owner_id: "ann", labels: { team: "x" } } } });
    const again = await dispatch("sessions.create", { idempotency_key: "k1" });
    expect(again).toMatchObject({ ok: true, status: 200, data: { created: false } });
    const sessionId = (created as any).data.session.id as string;

    const { host } = running;
    const turn = await host.generate({ caller: ANN, sessionId, message: "the pelican flew" });
    const file = await host.attach({ caller: ANN, sessionId, name: "a.txt", mediaType: "text/plain", data: new TextEncoder().encode("abc") });

    const calls: readonly (readonly [string, unknown])[] = [
      ["meta.info", {}],
      ["meta.whoami", {}],
      ["files.list", { session_id: sessionId }],
      ["files.units.read", { file_id: file.id, from: 0 }],
      ["history.search", { query: "pelican", mode: "keyword" }],
      ["history.read", { session_id: sessionId, scopes: ["turn_edges"] }],
      ["memory.facts.add", { session_id: sessionId, kind: "fact", statement: "pelicans fly" }],
      ["memory.search", { text: "pelicans" }],
      ["config.describe", {}],
      ["config.explain", { key: "files.maxBytes" }],
      ["config.doctor", {}],
      ["admin.files.collect", {}],
      ["admin.drain", {}],
      ["operations.catalogue", {}],
      ["sessions.operations.run", { session_id: sessionId, operation: OPERATIONS["title.generate"].id, input: { title: "Renamed" } }],
      ["sessions.operations.list", { session_id: sessionId }],
      ["files.delete", { file_id: file.id }],
      ["sessions.delete", { session_id: sessionId }],
    ];
    expect(turn.turn.state).toBe("final_answer");
    for (const [method, params] of calls) {
      const out = await dispatch(method, params);
      expect({ method, ok: out.ok, error: out.ok ? null : out.error }).toEqual({ method, ok: true, error: null });
    }
  });

  test("a download is a stream with its media type, and a range is resolved", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const file = await running.host.attach({ caller: ANN, sessionId, name: "r.txt", mediaType: "text/plain", data: new TextEncoder().encode("0123456789") });
    const part = await running.server.dispatch({ method: "files.read", params: { file_id: file.id }, caller: ann, range: { start: 2, end: 4 } });
    expect(part).toMatchObject({ ok: true, status: 206, download: { mediaType: "text/plain", size: 10, range: { start: 2, end: 4 } } });
    expect(await new Response((part as any).download.stream).text()).toBe("234");
    const past = await running.server.dispatch({ method: "files.read", params: { file_id: file.id }, caller: ann, range: { start: 50 } });
    expect(past).toMatchObject({ ok: false, status: 416, error: { code: "range_not_satisfiable" } });
  });
});

/** Methods the server may leave unbound, and why. Empty: a method with no binding is a failing test, not a silent 501. */
const UNBOUND_EXCEPTIONS: Readonly<Record<string, string>> = {};

describe("the binding table", () => {
  test("every method of the catalogue has a binding, and every binding is a method of the catalogue", () => {
    const names = Object.keys(METHODS);
    const bound = [...Object.keys(HOST_BINDINGS), ...Object.keys(HOST_STREAMS)];
    expect(bound.filter((name) => !names.includes(name))).toEqual([]);
    expect(names.filter((name) => !bound.includes(name) && !(name in UNBOUND_EXCEPTIONS))).toEqual([]);
    expect(running.server.dispatch.unbound().filter((name) => !(name in UNBOUND_EXCEPTIONS))).toEqual([]);
    expect(names.length).toBe(257);
  });

  test("a method with no binding answers not_implemented (the code stays for a method added before its binding)", async () => {
    const saved = HOST_BINDINGS["meta.whoami"]!;
    delete (HOST_BINDINGS as Record<string, unknown>)["meta.whoami"];
    try {
      expect(await dispatch("meta.whoami", {}, ann)).toMatchObject({ ok: false, status: 501, error: { code: "not_implemented" } });
    } finally {
      (HOST_BINDINGS as Record<string, unknown>)["meta.whoami"] = saved;
    }
  });
});
