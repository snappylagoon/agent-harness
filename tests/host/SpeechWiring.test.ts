import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { encodePcm16Wav } from "@agent-harness/core/Wav";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { FakeEngineDriver, createLocalSpeech, createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

// The host's `localTranscriber` option: the `local` provider reaches the port through the seam, and the host disposes it.

const ADDRESS = "local:whisper-tiny";
const CONFIG = join(import.meta.dir, "..", "..", "config");
const dirs: string[] = [];
const hosts: IHost[] = [];


async function open(transcriber?: LocalTranscriber): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-speech-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(CONFIG, "model_labs.yaml"), providers: join(CONFIG, "model_providers.yaml"), user: join(dir, "models.user.yaml") } },
      { id: "local", module: "@agent-harness/plugin-providers/Local" },
    ] as never,
    ...(transcriber === undefined ? {} : { localTranscriber: transcriber }),
  });
  hosts.push(host);
  return host;
}

async function transcribe(host: IHost): Promise<unknown> {
  const upload = { kind: "multipart", model: ADDRESS, file: { bytes: encodePcm16Wav(new Int16Array([1, 2, 3])), contentType: "audio/wav", filename: "a.wav" }, fields: {} };
  return await host.withEnv((env) => env.client!.transcribeWire(upload as never));
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("the host's localTranscriber option", () => {
  test("the local provider answers the text of the given transcriber", async () => {
    const answer = (await transcribe(await open({ availability: () => ({ available: true }), transcribe: async () => "spoken text" }))) as { result: { text: string } };
    expect(answer.result.text).toBe("spoken text");
  });

  test("without one the call answers speech_not_available", async () => {
    expect(await transcribe(await open())).toMatchObject({ code: AiErrorCode.SpeechNotAvailable });
  });

  test("disposing the host disposes the transcriber", async () => {
    let disposed = 0;
    const host = await open({ availability: () => ({ available: true }), transcribe: async () => "", dispose: async () => void (disposed += 1) } as LocalTranscriber);
    await host.dispose();
    expect(disposed).toBe(1);
  });
});

describe("createLocalSpeech", () => {
  test("with no engine and no model it is unavailable and says why", () => {
    const dir = mkdtempSync(join(tmpdir(), "host-speech-"));
    dirs.push(dir);
    const none = createLocalSpeech({ dataDir: dir, driver: new FakeEngineDriver(undefined, { available: false, reason: "no engine here" }) });
    expect(none.transcriber.availability()).toEqual({ available: false, reason: "no engine here" });
    const noModel = createLocalSpeech({ dataDir: dir, driver: new FakeEngineDriver() });
    expect(noModel.transcriber.availability()).toMatchObject({ available: false });
    expect(noModel.models.modelPath("whisper-tiny")).toBeNull();
  });
});
