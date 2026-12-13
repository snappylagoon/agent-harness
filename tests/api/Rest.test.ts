import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AI_PREFIX, HARNESS_PREFIX } from "@agent-harness/protocol";

import { SHUTDOWN_PATH, SERVER_VERSION, buildId } from "@agent-harness/api";

import { bearer, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The REST surface over a real `Bun.serve` on a free port: routes from the catalogue, the envelope, auth at the door, files as raw
// bodies and ranged downloads, limits.

let running: Running;
beforeAll(async () => {
  running = await startServer({}, { limits: { jsonBytes: 2048, uploadBytes: 4096 }, corsOrigins: ["http://app.test"] });
});
afterAll(cleanup);

describe("auth and the envelope", () => {
  test("/healthz answers without a token, with the protocol version header", async () => {
    const { response, json } = await call(running, "GET", "/healthz", { token: null });
    expect(json).toEqual({ ok: true, data: { status: "ok", version: SERVER_VERSION, build_id: buildId() } });
    expect(response.headers.get("Protocol-Version")).toBe("1");
  });

  const table: readonly (readonly [label: string, verb: string, path: string, options: Parameters<typeof call>[3], status: number, code: string])[] = [
    ["no token", "GET", `${HARNESS_PREFIX}/meta`, { token: null }, 401, "unauthenticated"],
    ["a token nobody issued", "GET", `${HARNESS_PREFIX}/meta`, { token: "agha_who_nope" }, 401, "unauthenticated"],
    ["a token without the scope", "POST", `${HARNESS_PREFIX}/sessions`, { token: "agha_reader_secret", body: {} }, 403, "forbidden_scope"],
    ["a path that is no route", "GET", `${HARNESS_PREFIX}/nothing`, {}, 404, "method_not_found"],
    ["a harness route without the prefix", "GET", "/whoami", {}, 404, "method_not_found"],
    ["a verb the route does not take", "PUT", `${HARNESS_PREFIX}/sessions`, { body: {} }, 405, "method_not_allowed"],
    ["a protocol version outside the range", "GET", `${HARNESS_PREFIX}/meta`, { headers: { "Protocol-Version": "9" } }, 406, "protocol_version_unsupported"],
    ["a body that is not JSON", "POST", `${HARNESS_PREFIX}/sessions`, { headers: { "Content-Type": "text/plain" }, body: "x" }, 415, "unsupported_media_type"],
    ["a param the schema does not know", "POST", `${HARNESS_PREFIX}/sessions`, { body: { colour: "red" } }, 400, "invalid_params"],
    ["a body past the limit", "POST", `${HARNESS_PREFIX}/history/search`, { body: { query: "x".repeat(3000) } }, 413, "payload_too_large"],
    ["a session that is not there", "GET", `${HARNESS_PREFIX}/sessions/abc/files`, {}, 404, "session_not_found"],
  ];
  test.each(table)("%s", async (_label, verb, path, options, status, code) => {
    const { json, status: got } = await call(running, verb, path, options);
    expect({ status: got, ok: json.ok, code: json.error.code }).toEqual({ status, ok: false, code });
  });

  test("a harness route under the model API prefix answers in the OpenRouter error shape", async () => {
    const { json, status } = await call(running, "GET", `${AI_PREFIX}/whoami`, {});
    expect({ status, code: json.error.code, ok: json.ok }).toEqual({ status: 404, code: 404, ok: undefined });
  });

  test("CORS is closed unless an origin is configured, and then only for it", async () => {
    const closed = await fetch(`${running.url}/healthz`, { headers: { Origin: "http://evil.test" } });
    expect(closed.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const open = await fetch(`${running.url}/healthz`, { headers: { Origin: "http://app.test" } });
    expect(open.headers.get("Access-Control-Allow-Origin")).toBe("http://app.test");
  });
});

describe("a session and a file over REST", () => {
  test("create with an idempotency key, attach raw bytes, list, ranged download, delete", async () => {
    const first = await call(running, "POST", `${HARNESS_PREFIX}/sessions`, { body: { title: "rest" }, headers: { "Idempotency-Key": "rest-1" } });
    expect(first.status).toBe(201);
    const again = await call(running, "POST", `${HARNESS_PREFIX}/sessions`, { body: {}, headers: { "Idempotency-Key": "rest-1" } });
    expect({ status: again.status, created: again.json.data.created, id: again.json.data.session.id }).toEqual({ status: 200, created: false, id: first.json.data.session.id });
    const id = first.json.data.session.id as string;

    const up = await fetch(`${running.url}${HARNESS_PREFIX}/sessions/${id}/files?name=digits.txt`, { method: "POST", headers: { ...bearer("agha_ann_secret"), "Content-Type": "text/plain" }, body: "0123456789" });
    const attached = (await up.json()) as any;
    expect({ status: up.status, name: attached.data.name, media: attached.data.media_type, bytes: attached.data.bytes }).toEqual({ status: 201, name: "digits.txt", media: "text/plain", bytes: 10 });

    const listed = await call(running, "GET", `${HARNESS_PREFIX}/sessions/${id}/files`);
    expect(listed.json.data.items.map((file: any) => file.id)).toEqual([attached.data.id]);

    const whole = await fetch(`${running.url}${HARNESS_PREFIX}/files/${attached.data.id}/content`, { headers: bearer("agha_ann_secret") });
    expect({ status: whole.status, type: whole.headers.get("Content-Type"), text: await whole.text() }).toEqual({ status: 200, type: "text/plain", text: "0123456789" });

    const ranges: readonly (readonly [header: string, status: number, body: string, contentRange: string])[] = [
      ["bytes=2-4", 206, "234", "bytes 2-4/10"],
      ["bytes=7-", 206, "789", "bytes 7-9/10"],
      ["bytes=-3", 206, "789", "bytes 7-9/10"],
    ];
    for (const [header, status, body, contentRange] of ranges) {
      const part = await fetch(`${running.url}${HARNESS_PREFIX}/files/${attached.data.id}/content`, { headers: { ...bearer("agha_ann_secret"), Range: header } });
      expect({ header, status: part.status, body: await part.text(), range: part.headers.get("Content-Range") }).toEqual({ header, status, body, range: contentRange });
    }
    const past = await fetch(`${running.url}${HARNESS_PREFIX}/files/${attached.data.id}/content`, { headers: { ...bearer("agha_ann_secret"), Range: "bytes=50-" } });
    expect({ status: past.status, range: past.headers.get("Content-Range") }).toEqual({ status: 416, range: "bytes */10" });

    expect((await call(running, "DELETE", `${HARNESS_PREFIX}/files/${attached.data.id}`)).json).toEqual({ ok: true, data: { deleted: true } });
    expect((await call(running, "GET", `${HARNESS_PREFIX}/files/${attached.data.id}/content`)).status).toBe(404);
  });

  test("an upload past the limit is refused before it is read", async () => {
    const { session } = await running.host.createSession({ caller: { id: "ann", name: null, kind: "user" } as never });
    const up = await fetch(`${running.url}${HARNESS_PREFIX}/sessions/${session.id}/files?name=big.bin`, { method: "POST", headers: bearer("agha_ann_secret"), body: new Uint8Array(5000) });
    expect({ status: up.status, code: ((await up.json()) as any).error.code }).toEqual({ status: 413, code: "payload_too_large" });
  });
});

describe("models", () => {
  test("the capabilities of an offering carry their sets (modalities, parameters, efforts) as arrays", async () => {
    const { json } = await call(running, "GET", `${HARNESS_PREFIX}/models`);
    const capabilities = json.data.items[0].capabilities;
    expect(capabilities.input.modalities).toContain("text");
    expect(Array.isArray(capabilities.input.parameters)).toBe(true);
    expect(Array.isArray(capabilities.input.reasoning.supportedEfforts)).toBe(true);
  });
});

describe("shutdown", () => {
  test("the shutdown route needs the operator scope, then stops the server and disposes the host", async () => {
    const refused = await fetch(`${running.url}${SHUTDOWN_PATH}`, { method: "POST", headers: bearer("agha_reader_secret") });
    expect(refused.status).toBe(403);
    const answered = await fetch(`${running.url}${SHUTDOWN_PATH}`, { method: "POST", headers: bearer("agha_ops_secret") });
    expect({ status: answered.status, body: await answered.json() }).toEqual({ status: 202, body: { ok: true, data: { stopping: true } } });
    await Promise.race([running.server.closed, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("STALE: the server did not stop")), 10_000))]);
    await expect(fetch(`${running.url}/healthz`)).rejects.toThrow();
  });
});
