import { describe, expect, test } from "bun:test";

import { AgentError, createClient } from "@agent-harness/client-sdk/index";
import { createFakeLocal } from "@agent-harness/client-sdk/testing";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { authOk, envelope, errorEnvelope, fakeWebSocket, stubFetch } from "./Stubs";

// The speech methods through the generic client: REST routes, the socket-only `speech.audio`, the `speech.follow` stream and a coded refusal.

const MODEL = { state: "ready", percent: null, error: null, reason: null };

describe("speech over REST", () => {
  test.each([
    { name: "status", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.status(), verb: "GET", path: `${HARNESS_PREFIX}/speech`, body: null },
    { name: "download", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.download({ consent: true }), verb: "POST", path: `${HARNESS_PREFIX}/speech/download`, body: { consent: true } },
    { name: "download_cancel", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.downloadCancel(), verb: "POST", path: `${HARNESS_PREFIX}/speech/download/cancel`, body: null },
    { name: "download_cancel of one", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.downloadCancel({ modelId: "parakeet-tdt-v3" }), verb: "POST", path: `${HARNESS_PREFIX}/speech/download/cancel`, body: { model_id: "parakeet-tdt-v3" } },
    { name: "model_remove", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.modelRemove({ modelId: "parakeet-tdt-v3" }), verb: "POST", path: `${HARNESS_PREFIX}/speech/models/parakeet-tdt-v3/remove`, body: null },
    { name: "start with options", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.start({ run: 1, removeFillers: true, vocabulary: [{ term: "Kubernetes", heardAs: "cube er nets" }], useGpu: true, keepLoadedS: 60 }), verb: "POST", path: `${HARNESS_PREFIX}/speech/sessions`, body: { run: 1, remove_fillers: true, vocabulary: [{ term: "Kubernetes", heard_as: "cube er nets" }], use_gpu: true, keep_loaded_s: 60 } },
    { name: "start with early off", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.start({ run: 3, early: "off" }), verb: "POST", path: `${HARNESS_PREFIX}/speech/sessions`, body: { run: 3, early: "off" } },
    { name: "start", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.start({ language: "en", run: 2, model: "openai:whisper-1" }), verb: "POST", path: `${HARNESS_PREFIX}/speech/sessions`, body: { language: "en", run: 2, model: "openai:whisper-1" } },
    { name: "consent", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.consent({ model: "openai:whisper-1", granted: true }), verb: "POST", path: `${HARNESS_PREFIX}/speech/consent`, body: { model: "openai:whisper-1", granted: true } },
    { name: "stop", call: (sdk: ReturnType<typeof make>["sdk"]) => sdk.speech.stop({ sessionId: "sp_1", run: 2, cancel: true }), verb: "POST", path: `${HARNESS_PREFIX}/speech/sessions/sp_1/stop`, body: { run: 2, cancel: true } },
  ])("speech.$name is $verb $path", async ({ call, verb, path, body }) => {
    const { sdk, seen } = make();
    await call(sdk);
    expect(seen[0]!.method).toBe(verb);
    expect(seen[0]!.url.pathname).toBe(path);
    if (body !== null) {
      expect(JSON.parse(seen[0]!.body as string)).toEqual(body);
    }
  });

  test("a refusal keeps its code", async () => {
    const stub = stubFetch(() => errorEnvelope(422, "speech_consent_required"));
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", fetch: stub.fetch });
    expect(await sdk.speech.download({ consent: true }).catch((caught: AgentError) => caught)).toMatchObject({ code: "speech_consent_required" });
  });
});

describe("speech over the socket and the stream", () => {
  test("speech.audio is a request frame on the socket, not a REST call", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "speech.audio") {
        socket.send({ id: frame.id, result: { accepted_seq: 0 } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, fetch: stubFetch(() => envelope({})).fetch, heartbeatMs: 0 });
    expect(await sdk.speech.audio({ sessionId: "sp_1", run: 1, seq: 0, pcmB64: "AAAA" })).toEqual({ acceptedSeq: 0 });
    expect(net.sockets[0]!.server.received.find((frame) => frame.method === "speech.audio")?.params).toEqual({ session_id: "sp_1", run: 1, seq: 0, pcm_b64: "AAAA" });
  });

  test("speech.follow yields the events with their run", async () => {
    const { client } = createFakeLocal({}, { "speech.follow": [{ cursor: "1", event: { kind: "phrase", run: 1, text: "hello" } }, { cursor: "2", event: { kind: "ended", run: 1 } }] });
    const kinds: string[] = [];
    for await (const event of client.speech.follow({ sessionId: "sp_1" })) {
      kinds.push(`${(event as { kind: string }).kind}:${(event as { run: number }).run}`);
    }
    expect(kinds).toEqual(["phrase:1", "ended:1"]);
  });
});

function make() {
  const stub = stubFetch((seen) => envelope(seen.url.pathname.endsWith("/sessions") ? { session_id: "sp_1", run: 2 } : seen.url.pathname.endsWith("/stop") ? { stopped: true } : seen.url.pathname.endsWith("/speech") ? { availability: { available: true, reason: null, platform: "win32", arch: "x64" }, engine: "e", model: { id: "m", name: "n", size_bytes: 1, sha256: "x", revision: "r", licence: "l", source_url: "u" }, model_state: MODEL, destination: { state: "local", model: "local:whisper-tiny" } } : seen.url.pathname.endsWith("/consent") ? { model: "openai:whisper-1", granted: true } : MODEL));
  return { sdk: createClient({ baseUrl: "http://host.test/", token: "tok", fetch: stub.fetch }), seen: stub.seen };
}
