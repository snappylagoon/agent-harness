import { expect, test } from "bun:test";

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

test("three frames give one phrase, stop gives the final and ends, each with the run", async () => {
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
  expect(got).toEqual([{ kind: "phrase", run: 7, text: DEMO_PHRASE }, { kind: "final", run: 7, text: DEMO_PHRASE }, { kind: "ended", run: 7 }]);
});

test("status reports the destination; a remote address needs consent before start", async () => {
  const { client } = createDemoBackend({ validate: true });
  const remote = "openai:whisper-1";
  expect((await client.speech.status()).destination).toEqual({ state: "local", model: "local:whisper-tiny" });
  expect((await client.speech.status({ model: remote })).destination).toEqual({ state: "remote_needs_consent", model: remote });
  await expect(client.speech.start({ model: remote, run: 1 })).rejects.toMatchObject({ code: "speech_consent_required" });
  expect(await client.speech.consent({ model: remote, granted: true })).toEqual({ model: remote, granted: true });
  expect((await client.speech.status({ model: remote })).destination.state).toBe("remote");
  await client.speech.start({ model: remote, run: 1 });
});
