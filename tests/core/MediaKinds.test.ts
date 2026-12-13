import { describe, expect, test } from "bun:test";

import { AiClient } from "@agent-harness/core/Client";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { ChatRoute, IAiBinding } from "@agent-harness/core/Execution";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { aiCallError, isAiCallError } from "@agent-harness/core/generation/Result";
import { AiFileMedium } from "@agent-harness/core/Media";
import type { MediaBytes, TranscribeRequest } from "@agent-harness/core/MediaKinds";
import { AiModelCapabilitiesSchema, AiOutputModality, textInMediaOut, textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";

const media = (modality: AiOutputModality) => textInMediaOut({ modality, contextTokens: 1000 });
const hearing = AiModelCapabilitiesSchema.parse({
  input: { modalities: new Set([AiFileMedium.Text, AiFileMedium.Audio]), maxTokens: 1000 },
  output: { modalities: new Set([AiOutputModality.Text]), maxTokens: 1000 },
});

const lab = (id: string, capabilities: typeof hearing) => AiLabModelSchema.parse({ id, labId: "lab", name: id, settings: modelSettingsOf(capabilities) });
const offered = (providerId: string, id: string) => AiProviderModelSchema.parse({ providerId, id, labModelId: id });

const catalogue = new InMemoryCatalogue({
  labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
  labModels: [
    lab("painter", media(AiOutputModality.Image)),
    lab("director", media(AiOutputModality.Video)),
    lab("speaker", media(AiOutputModality.Audio)),
    lab("listener", hearing),
    lab("talker", textInTextOut({ contextTokens: 1000, outputTokens: 100 })),
  ],
  providers: [AiProviderSchema.parse({ id: "p1", protocol: "p" }), AiProviderSchema.parse({ id: "p2", protocol: "p" })],
  providerModels: ["painter", "director", "speaker", "listener"].flatMap((id) => [offered("p1", id), offered("p2", id)]).concat([offered("p1", "talker")]),
});

const failing = (retryable: boolean): AiCallError => aiCallError({ kind: AiCallErrorKind.Transport, code: "boom", message: "down", retryable });
const file: MediaBytes = { bytes: new Uint8Array([1, 2]), contentType: "audio/mpeg" };

/** A binding that records `<method>@<provider>:<model-or-job>` for every call and answers per provider. */
class FakeMedia implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  readonly sent: string[] = [];
  constructor(private readonly errors: Readonly<Record<string, AiCallError>> = {}) {}

  // eslint-disable-next-line require-yield
  async *stream(): AsyncGenerator<never> {
    throw new Error("no chat here");
  }

  private answer<T>(method: string, route: ChatRoute, what: string, value: T): T | AiCallError {
    this.sent.push(`${method}@${route.provider.id}:${what}`);
    return this.errors[route.provider.id] ?? value;
  }

  async image(request: { model: string }, route: ChatRoute) {
    return this.answer("image", route, request.model, { created: 1, data: [] } as never);
  }
  async imageJobCreate(request: { model: string }, route: ChatRoute) {
    return this.answer("imageJobCreate", route, request.model, { id: "job-1", status: "pending" } as never);
  }
  async imageJobGet(jobId: string, route: ChatRoute) {
    return this.answer("imageJobGet", route, jobId, { id: jobId, status: "completed" } as never);
  }
  async videoCreate(request: { model: string }, route: ChatRoute) {
    return this.answer("videoCreate", route, request.model, { id: "vid-1", status: "pending" } as never);
  }
  async videoGet(jobId: string, route: ChatRoute) {
    return this.answer("videoGet", route, jobId, { id: jobId, status: "completed" } as never);
  }
  async videoContent(jobId: string, route: ChatRoute) {
    return this.answer("videoContent", route, jobId, { ...file, contentType: "video/mp4" });
  }
  async speech(request: { model: string }, route: ChatRoute) {
    return this.answer("speech", route, request.model, file);
  }
  async transcribe(request: TranscribeRequest, route: ChatRoute) {
    return this.answer("transcribe", route, request.model, { text: "hi" } as never);
  }
}

const clientOf = (binding: IAiBinding) => new AiClient(catalogue, () => binding);
const bare: IAiBinding = { shape: BINDING_SHAPE_CHAT, async *stream() {} };
const upload = (model: string): TranscribeRequest => ({ kind: "multipart", model, file: { ...file, filename: "a.mp3" }, fields: { model, language: "en" } });

/** One call per client method, with the card and the address of a model that serves it. */
const calls = [
  ["image", "painter", (c: AiClient, model: string) => c.imageWire({ model, prompt: "x" })],
  ["imageJobCreate", "painter", (c: AiClient, model: string) => c.imageJobCreate({ model, prompt: "x" })],
  ["videoCreate", "director", (c: AiClient, model: string) => c.videoCreate({ model, prompt: "x" })],
  ["speech", "speaker", (c: AiClient, model: string) => c.speechWire({ model, input: "x", voice: "v" })],
  ["transcribe", "listener", (c: AiClient, model: string) => c.transcribeWire({ model, input_audio: { data: "AA==", format: "mp3" } })],
] as const;

describe("the wire-shaped media methods of AiClient", () => {
  test.each(calls)("%s: an address goes to its provider with the wire id; the answer names the provider", async (method, card, call) => {
    const binding = new FakeMedia();
    const answer = await call(clientOf(binding), `p2:${card}`);
    expect(isAiCallError(answer)).toBe(false);
    expect(answer).toMatchObject({ providerId: "p2", model: card });
    expect(binding.sent).toEqual([`${method}@p2:${card}`]);
  });

  test.each(calls)("%s: a card falls to the next offering only on a retryable error", async (method, card, call) => {
    const retry = new FakeMedia({ p1: failing(true) });
    expect(await call(clientOf(retry), card)).toMatchObject({ providerId: "p2" });
    expect(retry.sent).toEqual([`${method}@p1:${card}`, `${method}@p2:${card}`]);
    const final = new FakeMedia({ p1: failing(false) });
    expect(isAiCallError(await call(clientOf(final), card))).toBe(true);
    expect(final.sent).toEqual([`${method}@p1:${card}`]);
  });

  test.each(calls)("%s: a binding without the method serves no such kind", async (_method, card, call) => {
    expect(await call(clientOf(bare), `p1:${card}`)).toMatchObject({ kind: "request", code: "unsupported_kind" });
  });

  test.each(calls)("%s: a model of another modality is refused before any binding call", async (_method, _card, call) => {
    const binding = new FakeMedia();
    expect(await call(clientOf(binding), "p1:talker")).toMatchObject({ kind: "request", code: "unsupported_kind" });
    expect(binding.sent).toEqual([]);
  });

  test("provider.only and provider.order route a card", async () => {
    const binding = new FakeMedia();
    await clientOf(binding).imageWire({ model: "painter", prompt: "x", provider: { only: ["p2"] } });
    await clientOf(binding).speechWire({ model: "speaker", input: "x", voice: "v", provider: { order: ["p2", "p1"] } });
    expect(binding.sent).toEqual(["image@p2:painter", "speech@p2:speaker"]);
  });

  test("a multipart transcription is sent with the wire id in the model field", async () => {
    const seen: TranscribeRequest[] = [];
    const binding = new FakeMedia();
    const spy: IAiBinding = { ...binding, stream: binding.stream, transcribe: async (request) => (seen.push(request), { text: "hi" } as never) };
    await clientOf(spy).transcribeWire(upload("p1:listener"));
    expect(seen[0]).toMatchObject({ kind: "multipart", model: "listener", fields: { model: "listener", language: "en" } });
  });

  test.each([
    ["imageJobGet", "painter", (c: AiClient, address: string) => c.imageJobGet(address, "job-9")],
    ["videoGet", "director", (c: AiClient, address: string) => c.videoGet(address, "job-9")],
    ["videoContent", "director", (c: AiClient, address: string) => c.videoContent(address, "job-9")],
  ] as const)("%s goes to the provider of the pinned address only, even when it fails", async (method, card, call) => {
    const binding = new FakeMedia({ p2: failing(true) });
    const answer = await call(clientOf(binding), `p2:${card}`);
    expect(isAiCallError(answer)).toBe(true);
    expect(binding.sent).toEqual([`${method}@p2:job-9`]);
    const ok = await call(clientOf(new FakeMedia()), `p1:${card}`);
    expect(ok).toMatchObject({ providerId: "p1" });
  });

  test("a job is read at an address, not a card", async () => {
    expect(await clientOf(new FakeMedia()).videoGet("director", "job-9")).toMatchObject({ kind: "request", code: "invalid_request" });
  });
});
