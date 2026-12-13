import { describe, expect, test } from "bun:test";

import { AgentError, createClient } from "@agent-harness/client-sdk/index";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { authOk, envelope, errorEnvelope, fakeWebSocket, stubFetch } from "./Stubs";
import type { Seen } from "./Stubs";

const client = (answer: (seen: Seen) => Response | Promise<Response>) => {
  const stub = stubFetch(answer);
  return { sdk: createClient({ baseUrl: "http://host.test/", token: "tok-1", fetch: stub.fetch }), seen: stub.seen };
};

describe("REST: one request per method", () => {
  const cases: {
    name: string;
    call: (sdk: ReturnType<typeof client>["sdk"]) => Promise<unknown>;
    verb: string;
    path: string;
    query?: string;
    body?: unknown;
    data: unknown;
    result: unknown;
  }[] = [
    {
      name: "a POST with a JSON body in snake_case",
      call: (sdk) => sdk.sessions.create({ sessionType: "chat", title: "Hi", labels: { teamName: "a" } }),
      verb: "POST",
      path: `${HARNESS_PREFIX}/sessions`,
      body: { session_type: "chat", title: "Hi", labels: { teamName: "a" } },
      data: { id: "s1", session_type: "chat", created_at: "2026-12-02T09:30:00.000Z" },
      result: { id: "s1", sessionType: "chat", createdAt: "2026-12-02T09:30:00.000Z" },
    },
    {
      name: "a GET with a path parameter",
      call: (sdk) => sdk.sessions.get({ sessionId: "s 1" }),
      verb: "GET",
      path: `${HARNESS_PREFIX}/sessions/s%201`,
      data: { id: "s 1" },
      result: { id: "s 1" },
    },
    {
      name: "a GET with a query: scalars and a labels map as repeated label=key:value",
      call: (sdk) => sdk.sessions.list({ limit: 5, labels: { team: "a", env: "b" } }),
      verb: "GET",
      path: `${HARNESS_PREFIX}/sessions`,
      query: "limit=5&label=team%3Aa&label=env%3Ab",
      data: { items: [{ id: "s1", owner_id: "u1" }], next_cursor: null },
      result: { items: [{ id: "s1", ownerId: "u1" }], nextCursor: null },
    },
    {
      name: "a safe POST that reads",
      call: (sdk) => sdk.history.search({ query: "x", sources: ["turn_edges"] }),
      verb: "POST",
      path: `${HARNESS_PREFIX}/history/search`,
      body: { query: "x", sources: ["turn_edges"] },
      data: { hits: [], next_cursor: null },
      result: { hits: [], nextCursor: null },
    },
    {
      name: "the alternative route when the turn id is absent",
      call: (sdk) => sdk.turns.cancel({ sessionId: "s1" }),
      verb: "POST",
      path: `${HARNESS_PREFIX}/sessions/s1/cancel`,
      body: {},
      data: { ok: true },
      result: { ok: true },
    },
    {
      name: "a DELETE",
      call: (sdk) => sdk.files.delete({ fileId: "f1" }),
      verb: "DELETE",
      path: `${HARNESS_PREFIX}/files/f1`,
      data: { deleted: true },
      result: { deleted: true },
    },
  ];

  test.each(cases)("$name", async ({ call, verb, path, query, body, data, result }) => {
    const { sdk, seen } = client(() => envelope(data));
    expect(await call(sdk)).toEqual(result as never);
    const request = seen[0]!;
    expect(request.method).toBe(verb);
    expect(request.url.pathname).toBe(path);
    expect(request.url.search.replace(/^\?/, "")).toBe(query ?? "");
    expect(request.body === null ? undefined : JSON.parse(request.body as string)).toEqual(body as never);
    expect(request.headers.get("Authorization")).toBe("Bearer tok-1");
    expect(request.headers.get("Protocol-Version")).toBe("1");
  });

  test("an idempotency key is a header, from the param or from the option, and never in the body", async () => {
    const { sdk, seen } = client(() => envelope({ id: "s1" }));
    await sdk.sessions.create({ idempotencyKey: "k1" });
    await sdk.sessions.create({}, { idempotencyKey: "k2" });
    expect(seen.map((request) => request.headers.get("Idempotency-Key"))).toEqual(["k1", "k2"]);
    expect(seen.map((request) => request.body)).toEqual(["{}", "{}"]);
  });

  test("every method is on the client under its camelCase dotted name", () => {
    const { sdk } = client(() => envelope({}));
    expect(typeof sdk.turns.queue.list).toBe("function");
    expect(typeof sdk.sessions.branchFromMessage).toBe("function");
    expect(typeof sdk.memory.facts.list).toBe("function");
    expect(typeof sdk.turns.follow).toBe("function");
  });
});

describe("REST: errors", () => {
  const cases: { name: string; answer: () => Response | Promise<Response>; code: string; status: number | null; details?: unknown }[] = [
    { name: "a 404 refusal", answer: () => errorEnvelope(404, "session_not_found", "No such session"), code: "session_not_found", status: 404 },
    { name: "a 409 conflict with details", answer: () => errorEnvelope(409, "turn_in_flight", "busy", { turn_id: "t1" }), code: "turn_in_flight", status: 409, details: { turn_id: "t1" } },
    { name: "a 422 refusal", answer: () => errorEnvelope(422, "invalid_input"), code: "invalid_input", status: 422 },
    { name: "an unauthenticated 401", answer: () => errorEnvelope(401, "unauthenticated"), code: "unauthenticated", status: 401 },
    { name: "a 429", answer: () => errorEnvelope(429, "queue_full"), code: "queue_full", status: 429 },
    { name: "a 500 that is not an envelope", answer: () => new Response("boom", { status: 500 }), code: "bad_response", status: 500 },
    { name: "a 200 that is not JSON", answer: () => new Response("<html>", { status: 200 }), code: "bad_response", status: 200 },
    { name: "a network failure", answer: () => Promise.reject(new TypeError("connection refused")), code: "network_error", status: null },
  ];

  test.each(cases)("$name", async ({ answer, code, status, details }) => {
    const { sdk } = client(answer);
    const error = await sdk.sessions.get({ sessionId: "s1" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({ code, status });
    if (details !== undefined) {
      expect((error as AgentError).details).toEqual(details as never);
    }
  });

  test("the request id of the server is kept on the error", async () => {
    const { sdk } = client(() => errorEnvelope(404, "session_not_found"));
    expect(await sdk.sessions.get({ sessionId: "s1" }).catch((caught: AgentError) => caught.requestId)).toBe("req-1");
  });

  test("wrong params fail before anything is sent", async () => {
    const { sdk, seen } = client(() => envelope({}));
    const error = await sdk.sessions.list({ limit: 0 }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "invalid_params" });
    expect(seen).toEqual([]);
  });
});

describe("REST: files and abort", () => {
  test.each([
    { name: "bytes", body: new Uint8Array([1, 2, 3]), contentType: "application/pdf", sent: "application/pdf" },
    { name: "a Blob with its own type", body: new Blob(["abc"], { type: "text/plain" }), contentType: undefined, sent: "text/plain" },
    { name: "bytes with no type", body: new Uint8Array([9]), contentType: undefined, sent: "application/octet-stream" },
  ])("upload: $name is the raw body, the name is in the query", async ({ body, contentType, sent }) => {
    const { sdk, seen } = client(() => envelope({ id: "f1", name: "a.bin", ingest_state: "pending" }, 201));
    const file = await sdk.files.attach({ sessionId: "s1", name: "a.bin" }, body, contentType === undefined ? {} : { contentType });
    expect(file).toMatchObject({ id: "f1", ingestState: "pending" });
    const request = seen[0]!;
    expect([request.method, request.url.pathname, request.url.search]).toEqual(["POST", `${HARNESS_PREFIX}/sessions/s1/files`, "?name=a.bin"]);
    expect(request.headers.get("Content-Type")).toStartWith(sent);
    expect(request.body).toEqual(body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body);
  });

  test("upload: a stream is sent as a stream", async () => {
    const { sdk, seen } = client(() => envelope({ id: "f1" }, 201));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    await sdk.files.attach({ sessionId: "s1", name: "a.bin" }, stream);
    expect(seen[0]!.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("download: a stream, with the headers; a range gives a 206", async () => {
    const { sdk, seen } = client(
      () => new Response(new Uint8Array([10, 11]), { status: 206, headers: { "Content-Type": "image/png", "Content-Length": "2", "Content-Range": "bytes 0-1/9" } }),
    );
    const file = await sdk.files.read({ fileId: "f1" }, { range: "bytes=0-1" });
    expect(seen[0]!.headers.get("Range")).toBe("bytes=0-1");
    expect(seen[0]!.url.pathname).toBe(`${HARNESS_PREFIX}/files/f1/content`);
    expect(file).toMatchObject({ status: 206, contentType: "image/png", contentLength: 2, contentRange: "bytes 0-1/9" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of file.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    expect(chunks.flatMap((chunk) => [...chunk])).toEqual([10, 11]);
  });

  test("download: an error is an AgentError", async () => {
    const { sdk } = client(() => errorEnvelope(404, "file_not_found"));
    expect(await sdk.files.read({ fileId: "f1" }).catch((caught: AgentError) => caught.code)).toBe("file_not_found");
  });

  test("ndjson: the trace lines of a turn arrive one by one", async () => {
    const lines = [{ v: 1, c: "commit", e: { kind: "turn.started", seq: 1 } }, { v: 1, c: "commit", e: { kind: "turn.finished", seq: 2 } }];
    const { sdk } = client(() => new Response(lines.map((line) => JSON.stringify(line)).join("\n") + "\n", { headers: { "Content-Type": "application/x-ndjson" } }));
    const got: unknown[] = [];
    for await (const line of sdk.traces.turn.read({ sessionId: "s1", turnId: "t1" })) {
      got.push(line);
    }
    expect(got).toEqual(lines);
  });

  test("abort: a signal cancels a pending request with the aborted code", async () => {
    const { sdk } = client(
      (seen) =>
        new Promise<Response>((_resolve, reject) => {
          seen.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const controller = new AbortController();
    const pending = sdk.sessions.get({ sessionId: "s1" }, { signal: controller.signal }).catch((caught: AgentError) => caught);
    controller.abort();
    expect(await pending).toMatchObject({ code: "aborted" });
  });
});

describe("REST: a method with a socket binding only", () => {
  test("terminals.input is a request frame on the socket, not a REST call", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "terminals.input") {
        socket.send({ id: frame.id, result: { bytes: 3 } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, fetch: stubFetch(() => envelope({})).fetch, heartbeatMs: 0 });
    expect(await sdk.terminals.input({ id: "term_1", dataB64: "YWJj" })).toEqual({ bytes: 3 });
    expect(net.sockets[0]!.server.received.find((frame) => frame.method === "terminals.input")?.params).toEqual({ id: "term_1", data_b64: "YWJj" });
  });
});
