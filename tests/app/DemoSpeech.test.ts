import { expect, test } from "bun:test";

import { DEFAULT_DICTATION_MODEL } from "@agent-harness/core/Speech";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_PHRASE } from "@agent-harness/app/demo/Speech";

// The demo's scripted dictation: the model steps not_downloaded, downloading, ready; one phrase and a final; the refusals.

const states = async (client: ReturnType<typeof createDemoBackend>["client"], times: number) => {
  const seen: string[] = [];
  for (let i = 0; i < times; i += 1) {
    seen.push((await client.speech.status()).modelState.state);
  }
  return seen;
};

test("the model goes from not_downloaded through downloading to ready", async () => {
  const { client } = createDemoBackend({ validate: true });
  expect(await states(client, 1)).toEqual(["not_downloaded"]);
  await client.speech.download({ consent: true });
  expect(await states(client, 2)).toEqual(["downloading", "ready"]);
});

test("start is refused without the model and while a session is open", async () => {
  const { client } = createDemoBackend({ validate: true });
  await expect(client.speech.start({ run: 1 })).rejects.toMatchObject({ code: "speech_model_missing" });
  await client.speech.download({ consent: true });
  await states(client, 2);
  await client.speech.start({ run: 1 });
  await expect(client.speech.start({ run: 2 })).rejects.toMatchObject({ code: "speech_session_busy" });
});

test("three frames give one partial and one phrase, stop gives the final and ends, each with the run", async () => {
  const { client } = createDemoBackend({ validate: true });
  await client.speech.download({ consent: true });
  await states(client, 2);
  const { sessionId } = await client.speech.start({ run: 7 });
  for (let seq = 0; seq < 3; seq += 1) {
    await client.speech.audio({ sessionId, run: 7, seq, pcmB64: "AAAA" });
  }
  await client.speech.stop({ sessionId, run: 7 });
  const got: unknown[] = [];
  for await (const event of client.speech.follow({ sessionId })) {
    got.push(event);
  }
  expect(got).toEqual([{ kind: "partial", run: 7, text: DEMO_PHRASE.slice(0, 12), phraseSeq: 1 }, { kind: "phrase", run: 7, text: DEMO_PHRASE }, { kind: "final", run: 7, text: DEMO_PHRASE }, { kind: "ended", run: 7 }]);
});

test("status reports the destination; a remote address needs consent before start", async () => {
  const { client } = createDemoBackend({ validate: true });
  const remote = "openai:whisper-1";
  expect((await client.speech.status()).destination).toEqual({ state: "local", model: DEFAULT_DICTATION_MODEL });
  expect((await client.speech.status({ model: remote })).destination).toEqual({ state: "remote_needs_consent", model: remote });
  await expect(client.speech.start({ model: remote, run: 1 })).rejects.toMatchObject({ code: "speech_consent_required" });
  expect(await client.speech.consent({ model: remote, granted: true })).toEqual({ model: remote, granted: true });
  expect((await client.speech.status({ model: remote })).destination.state).toBe("remote");
  await client.speech.start({ model: remote, run: 1 });
});

test("the demo has four local models; downloads and removals act on one model each", async () => {
  const { client } = createDemoBackend({ validate: true });
  const first = await client.speech.status();
  expect(first.models.map((model) => model.id)).toEqual(["parakeet-tdt-v3", "whisper-large-v3-turbo", "parakeet-tdt-v2", "whisper-tiny"]);
  expect(first.models.filter((model) => model.recommended).map((model) => model.id)).toEqual(["parakeet-tdt-v3"]);
  await client.speech.download({ consent: true, modelId: "parakeet-tdt-v3" });
  const rows = Object.fromEntries((await client.speech.status()).models.map((model) => [model.id, model.status.state]));
  expect(rows).toEqual({ "parakeet-tdt-v3": "downloading", "whisper-large-v3-turbo": "not_downloaded", "parakeet-tdt-v2": "not_downloaded", "whisper-tiny": "not_downloaded" });
  await client.speech.status();
  expect((await client.speech.status({ model: "local:parakeet-tdt-v3" })).modelState.state).toBe("ready");
  await client.speech.start({ model: "local:parakeet-tdt-v3", run: 1 });
  await expect(client.speech.modelRemove({ modelId: "nope" })).rejects.toMatchObject({ code: "invalid_input" });
  expect((await client.speech.modelRemove({ modelId: "parakeet-tdt-v3" })).state).toBe("not_downloaded");
});

test.each([
  { name: "auto is accepted", early: "auto", ok: true },
  { name: "off is accepted", early: "off", ok: true },
  { name: "another value is refused", early: "always", ok: false },
])("start early: $name", async ({ early, ok }) => {
  const { client } = createDemoBackend({ validate: true });
  await client.speech.download({ consent: true });
  await states(client, 2);
  const started = client.speech.start({ run: 1, early } as never);
  if (ok) {
    await started;
  } else {
    await expect(started).rejects.toBeDefined();
  }
});
