import { describe, expect, test } from "bun:test";

import { handleV1 } from "@agent-harness/api/v1/Router";
import { V1Path } from "@agent-harness/api/v1/Paths";
import type { IHost } from "@agent-harness/host";
import { InMemoryModelApiRecords, ModelApi } from "@agent-harness/host/ModelApi";
import { Scope } from "@agent-harness/protocol";
import { encodePcm16Wav } from "@agent-harness/core/Wav";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";

import { ANN } from "../api/Support";
import { localClient } from "../core/LocalClient";

// `POST /api/v1/ai/audio/transcriptions` over a real model API and the local binding with a fake port.

const port: LocalTranscriber = { availability: () => ({ available: true }), transcribe: async () => "spoken text" };

describe("the transcription route with the local provider", () => {
  test("answers the engine text and records the call at cost zero", async () => {
    const records = new InMemoryModelApiRecords();
    const modelApi = new ModelApi({ client: localClient(port) as never, records, offerings: async () => [] });
    const host = { authenticate: async () => ({ ok: true, caller: ANN, tenant: "default", scopes: [Scope.ModelsCall], tokenId: "t1", by: "test" }), modelApi } as unknown as IHost;
    const form = new FormData();
    form.set("model", "local:whisper-tiny");
    form.set("file", new Blob([encodePcm16Wav(new Int16Array([1, 2, 3]))], { type: "audio/wav" }), "a.wav");
    const response = await handleV1(
      new Request(`http://x${V1Path.Transcriptions}`, { method: "POST", headers: { authorization: "Bearer abc" }, body: form }),
      { host, options: { jsonBytes: 1 << 20, uploadBytes: 1 << 20, corsOrigins: [] }, closing: () => false, peer: () => null },
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { text: string }).text).toBe("spoken text");
    expect(await records.spentSince("t1", new Date(0))).toBe(0);
  });
});
