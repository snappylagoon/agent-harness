import { describe, expect, spyOn, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { storedFileBytesPart } from "@agent-harness/core/FileResolver";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { multimodalInTextOut, textInTextOut } from "@agent-harness/core/models/Capabilities";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { attachFile, collectFileBlobs, fileRefOf, listSessionFiles, readSessionFile } from "@agent-harness/sessions/services";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { embedPending } from "@agent-harness/sessions/services/SessionEmbedding";
import { sessionFileResolver } from "@agent-harness/sessions/services/SessionFileResolver";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { createLocalClient } from "@agent-harness/client-sdk";
import { METHODS, fromWire, toWire } from "@agent-harness/protocol";
import { runSend, IDLE_SEND } from "@agent-harness/app/features/chat/SendSteps";
import { sendMessage } from "@agent-harness/sessions/services/SessionQueue";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { sourceOf } from "./ServicesCSupport";

// An attachment from the store to the model: the reference a message holds, what the model is sent in its place (and what it is not),
// the refusals of the resolver, the copy on branching, and the embedding of an edge that holds a stored image.

const ann = AiCallerSchema.parse({ id: "ann" });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
/** What a chat request holds for the PNG: an image part with the bytes as a data URI. */
const PNG_PART = { type: "image_url" as const, image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` } };

const TEXT_ONLY = textInTextOut({ contextTokens: 100_000, outputTokens: 4000 });
const IMAGES = multimodalInTextOut({ contextTokens: 100_000, outputTokens: 4000, modalities: [AiFileMedium.Image] });

/** A scripted model with the capabilities it is given; it records every request it receives. */
class Model extends ScriptedGenerator {
  constructor(
    private readonly caps: AiModelCapabilities,
    ...script: ConstructorParameters<typeof ScriptedGenerator>
  ) {
    super(...script);
  }

  override async capabilities(): Promise<AiModelCapabilities> {
    return this.caps;
  }
}

async function world(caps: AiModelCapabilities = IMAGES, tenant = "acme", embedding: string | null = null) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant });
  await made.uow.commit();
  const model = new Model(caps, answer("seen"));
  const store = new MemoryFileStore();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, files: store, agents: sourceOf(model, { clock: made.clock }), heartbeatSeconds: 0,
    ...(embedding === null ? {} : { searchEmbedding: MemoryEmbeddingSchema.parse({ model: embedding, maxAttempts: 3 }) }),
  });
  const attach = (name: string, mediaType: string, data: Uint8Array = bytes("hello"), sessionId: string = seeded.session.id) =>
    attachFile(env, { caller: ann, sessionId, name, mediaType, data });
  // a turn with a message carrying the files: its output, and every event of the loop on the way
  const send = async (...files: ReturnType<typeof fileRefOf>[]) => {
    const events: { kind?: string; error?: unknown; context?: unknown }[] = [];
    let out: { turn: { id: string; state: string } } | null = null;
    for await (const item of generate(env, {
      caller: ann,
      sessionId: seeded.session.id,
      message: AiMessageSchema.parse({ role: AiRole.USER, content: [{ kind: "text", text: "what is this?" }, ...files] }),
    })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        out = item as never;
      } else {
        events.push(item as never);
      }
    }
    return { ...out!, events };
  };
  return { ...made, ...seeded, env, store, model, attach, send };
}

/** The second part of the first user message the model was sent (a chat part: an `image_url` or a `text`). */
const sentFile = (model: Model, call = 0): Record<string, unknown> | undefined => {
  const user = model.requests[call]?.messages.find((message) => message.role === "user") as { content: Record<string, unknown>[] } | undefined;
  return user?.content[1];
};

describe("what the model is sent for an attachment", () => {
  test.each(["existing", "new", "queued"])("composer SDK batch reaches the actual resolver (%s)", async (mode) => {
    const w = await world(IMAGES);
    let sessionId = w.session.id;
    const busy = mode === "queued" ? await sendMessage(w.env, { caller: ann, sessionId, message: "busy" }) : null;
    let pending: string | null = null;
    const sdk = createLocalClient(async ({ method, params, body, contentType }) => {
      if (method === "files.attach") {
        const file = await w.attach(String(params.name), contentType!, new Uint8Array(await (body as Blob).arrayBuffer()), String(params.session_id));
        return toWire(METHODS["files.attach"].result, file);
      }
      if (method === "turns.start") {
        const input = fromWire(METHODS["turns.start"].params, params) as { sessionId: string; message: unknown; idempotencyKey: string };
        const out = await sendMessage(w.env, { caller: ann, sessionId: input.sessionId, message: AiMessageSchema.parse(input.message), idempotencyKey: input.idempotencyKey });
        expect(out.queued).toBe(mode === "queued");
        pending = out.turn?.id ?? null;
        return toWire(METHODS["turns.start"].result, out);
      }
      throw new Error(`unexpected ${method}`);
    });
    const files = [new File([PNG], "image.png", { type: "image/png" }), new File(["pasted fixture 😀"], "pasted-text.txt", { type: "text/plain;charset=utf-8" })];
    await runSend({ current: IDLE_SEND }, {
      create: async () => { if (mode === "new") sessionId = (await seedSession(w.uow, { ownerId: ann.id, tenant: "acme" })).session.id; return sessionId; },
      attach: (id, file) => sdk.files.attach({ sessionId: id, name: file.name }, file, { contentType: file.type }),
      start: async (id, message, idempotencyKey) => { await sdk.turns.start({ sessionId: id, message }, { idempotencyKey }); },
    }, files);
    if (busy !== null) {
      await requestCancel(w.env, { caller: ann, sessionId, turnId: busy.turn!.id });
      pending = (await w.uow.turns.current(sessionId))?.id ?? null;
    }
    expect(pending).not.toBeNull();
    await executeTurn(w.env, { turnId: pending! });
    const content = w.model.requests[0]!.messages.find((message) => message.role === "user")!.content;
    expect(content).toContainEqual(PNG_PART);
    expect(content).toContainEqual({ type: "text", text: '<file name="pasted-text.txt" media_type="text/plain">\npasted fixture 😀\n</file>' });
  });

  test("an image arrives as bytes when the model takes images", async () => {
    const w = await world(IMAGES);
    const out = await w.send(fileRefOf(await w.attach("cat.png", "image/png", PNG)));
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(sentFile(w.model)).toEqual(PNG_PART);
  });

  test("a text file arrives as a text part labelled with its name", async () => {
    const w = await world(TEXT_ONLY);
    await w.send(fileRefOf(await w.attach("notes.txt", "text/plain", bytes("the plan"))));
    expect(sentFile(w.model)).toEqual({ type: "text", text: '<file name="notes.txt" media_type="text/plain">\nthe plan\n</file>' });
  });

  test.each([
    ["a PDF to a model with no documents", "report.pdf", "application/pdf", IMAGES, "the model takes no file files"],
    ["an image to a text model", "cat.png", "image/png", TEXT_ONLY, "the model takes no image files"],
  ])("%s ends the turn failed with file_unsupported, naming the file and why", async (_name, name, mediaType, caps, reason) => {
    const w = await world(caps);
    const out = await w.send(fileRefOf(await w.attach(name, mediaType, PNG)));
    expect(out.turn.state).toBe(SessionTurnState.Failed);
    expect(w.model.requests).toEqual([]);
    const failed = JSON.stringify(out.events.find((event) => event.kind === "model.failed")?.error);
    expect(failed).toContain(AiErrorCode.FileUnsupported);
    expect(failed).toContain(name);
    expect(failed).toContain(reason);
  });

  test("replay is byte-stable: the stored messages and the loop's events hold the reference, never the bytes", async () => {
    const w = await world(IMAGES);
    const file = await w.attach("cat.png", "image/png", PNG);
    const out = await w.send(fileRefOf(file));
    const user = (await w.uow.messages.ofTurns([out.turn.id])).map((row) => row.message).find((message) => message.role === AiRole.USER)!;
    expect(user.content[1]).toMatchObject({ source: { kind: "stored_file", fileId: file.id, sha256: file.sha256 } });
    expect(JSON.stringify(out.events)).not.toContain('"bytes"');
    // the second turn resolves it again from the same reference
    await generate(w.env, { caller: ann, sessionId: w.session.id, message: "and again?" });
    expect(sentFile(w.model, 1)).toEqual(PNG_PART);
  });
});

describe("the resolver follows only this session's files", () => {
  const ask = async (w: Awaited<ReturnType<typeof world>>, ref: ReturnType<typeof fileRefOf>) =>
    await sessionFileResolver(w.env, w.session).resolve(ref as never, IMAGES);

  test.each([
    ["a file of another session of the tenant", async (w: Awaited<ReturnType<typeof world>>) => {
      const other = (await seedSession(w.uow, { ownerId: "ann", tenant: "acme" })).session;
      return fileRefOf(await w.attach("a.png", "image/png", PNG, other.id));
    }],
    ["a file of another tenant", async (w: Awaited<ReturnType<typeof world>>) => {
      const other = (await seedSession(w.uow, { ownerId: "ann", tenant: "other" })).session;
      return fileRefOf(await w.attach("a.png", "image/png", PNG, other.id));
    }],
    ["a deleted file", async (w: Awaited<ReturnType<typeof world>>) => {
      const file = await w.attach("a.png", "image/png", PNG);
      await w.uow.sessionFiles.markDeleted(file.id, new Date());
      return fileRefOf(file);
    }],
    ["a file whose blob is gone", async (w: Awaited<ReturnType<typeof world>>) => {
      const file = await w.attach("a.png", "image/png", PNG);
      await w.store.delete(file.tenant, file.storeKey);
      return fileRefOf(file);
    }],
    ["a reference with another hash", async (w: Awaited<ReturnType<typeof world>>) => ({ ...fileRefOf(await w.attach("a.png", "image/png", PNG)), source: { kind: "stored_file", fileId: "x", sha256: "b".repeat(64) } }) as never],
    ["an id that is not there", async () => ({ ...fileRefOf({ id: "nope", name: "a.png", mediaType: "image/png", sha256: "a".repeat(64) } as never) })],
  ])("%s is file_not_found", async (_name, make) => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const w = await world();
    expect(await ask(w, await make(w))).toMatchObject({ code: AiErrorCode.FileNotFound });
    warn.mockRestore();
  });

  test("its own file resolves to bytes", async () => {
    const w = await world();
    const file = await w.attach("a.png", "image/png", PNG);
    expect(await ask(w, fileRefOf(file))).toMatchObject({ source: { kind: "bytes", data: PNG } });
    expect(storedFileBytesPart).toBeDefined();
  });
});

describe("branching keeps the files of the copied messages", () => {
  test("the branch reads the file after the original session is deleted and its blobs collected", async () => {
    const w = await world(IMAGES);
    const file = await w.attach("cat.png", "image/png", PNG);
    const out = await w.send(fileRefOf(file));
    const reply = (await w.uow.messages.ofTurns([out.turn.id])).map((row) => row.message).find((message) => message.role === AiRole.ASSISTANT)!;
    const branched = await branchFromMessage(w.env, { caller: ann, sessionId: w.session.id, messageId: reply.id! });
    const copy = (await listSessionFiles(w.env, { caller: ann, sessionId: branched.session.id }))[0]!;
    // a row of its own: a new id, the same blob, name and type
    expect(copy).toMatchObject({ name: "cat.png", mediaType: "image/png", sha256: file.sha256, storeKey: file.storeKey, sessionId: branched.session.id });
    expect(copy.id).not.toBe(file.id);
    expect(await w.uow.sessionFiles.countRefs("acme", file.sha256)).toBe(2);
    // the messages (and the turn's request) of the copy name the copy
    const copied = (await w.uow.messages.ofTurns([(await w.uow.turns.onTimeline(branched.timeline.id))[0]!.id])).map((row) => row.message);
    expect(JSON.stringify(copied)).toContain(copy.id);
    expect(JSON.stringify(copied)).not.toContain(file.id);
    // the original is untouched, and then gone
    expect((await listSessionFiles(w.env, { caller: ann, sessionId: w.session.id })).map((row) => row.id)).toEqual([file.id]);
    const handles = await deleteSession(w.env, { caller: ann, sessionId: w.session.id });
    expect(handles).toBeDefined();
    await collectFileBlobs(w.env, { limit: 10 });
    expect(await new Response((await readSessionFile(w.env, { caller: ann, fileId: copy.id })).stream).arrayBuffer()).toEqual(PNG.buffer);
    // and it still reaches a model from the branch
    w.model.requests.length = 0;
    await generate(w.env, { caller: ann, sessionId: branched.session.id, message: "again" });
    expect(sentFile(w.model)).toEqual(PNG_PART);
  });
});

describe("the embedder and a stored image", () => {
  const EMBEDDING = MemoryEmbeddingSchema.parse({ model: "fake:multi", maxAttempts: 3 });

  /** A client that embeds each input as [1, 0], and takes the media it is given. */
  const client = (modalities: string[]) => {
    const inputs: unknown[] = [];
    return {
      inputs,
      async resolve() {
        return { code: "unknown_model" };
      },
      async capabilities() {
        return { input: { purposes: false, inputsPerCall: 16, maxTokens: 512, limits: {}, modalities: new Set(modalities) }, output: { dimensions: new Set<number>() } };
      },
      async embed(_address: string, given: readonly unknown[]) {
        inputs.push(...given);
        return { message: { content: given.map(() => ({ kind: "embedding", vector: [1, 0] })) }, usage: null };
      },
    };
  };

  async function withImageEdge(model = "fake:multi") {
    const w = await world(IMAGES, "acme", model);
    const file = await w.attach("cat.png", "image/png", PNG);
    await w.send(fileRefOf(file));
    const turn = (await w.uow.turns.onTimeline(w.session.activeTimelineId!))[0]!;
    return { w, file, env: w.env, turn };
  }

  test("the image is read from the store and embedded as bytes", async () => {
    const { w, env, turn } = await withImageEdge();
    const model = client(["text", "image"]);
    await embedPending(createSessionEnv({ ...env, client: model as never }), EMBEDDING);
    expect(model.inputs.some((input) => typeof input === "object" && input !== null && (input as { source?: { kind?: string } }).source?.kind === "bytes")).toBe(true);
    expect((await w.uow.vectors.ofOwners("edge", [`${turn.id}:first`], "fake:multi")).some((vector) => vector.modality === "image")).toBe(true);
  });

  test.each([
    ["the blob is gone", async (x: Awaited<ReturnType<typeof withImageEdge>>) => void (await x.w.store.delete(x.file.tenant, x.file.storeKey)), ["text", "image"]],
    ["the model cannot take images", async () => undefined, ["text"]],
  ])("the edge is still embedded as text and the image is skipped with a reason when %s", async (_name, spoil, modalities) => {
    const x = await withImageEdge();
    await spoil(x);
    const model = client(modalities);
    await embedPending(createSessionEnv({ ...x.env, client: model as never }), EMBEDDING);
    expect(model.inputs.every((input) => typeof input === "string")).toBe(true);
    const vectors = await x.w.uow.vectors.ofOwners("edge", [`${x.turn.id}:first`], "fake:multi");
    expect(vectors.map((vector) => vector.modality)).toEqual(["text"]);
  });
});

