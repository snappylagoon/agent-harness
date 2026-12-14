import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { VectorOwnerKind } from "@agent-harness/sessions/records/index";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { requeueEmbeddings } from "@agent-harness/sessions/services/SessionEmbedding";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { DOCX, PPTX, XLSX, bytesOf, docx, para, pptx, xlsx } from "../extractors/Fixtures";

// Extraction of attached documents into text units, through the host only: attach, drain, units with labels; a file that cannot be read
// ends `failed` and the drain goes on; deleting the file removes its units.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: HostOptions = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-ingest-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { embedModel: "embed", replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    polling: { heartbeatSeconds: 5 },
    files: new MemoryFileStore(),
    extractors: true,
    // the sessions are made in tenant acme: the default policy is bound to the host's own tenant
    tenant: "acme",
    loops: { files: false, recovery: false },
    ...options,
  });
  hosts.push(host);
  return host;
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

const session = async (host: IHost): Promise<string> => (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
const attach = (host: IHost, sessionId: string, name: string, mediaType: string, data: Uint8Array) => host.attach({ caller: ann, sessionId, name, mediaType, data });
const unitsOf = (host: IHost, fileId: string) => host.withEnv((env) => env.uow.sessionFileUnits.listByFile(fileId));

describe("attached documents become units", () => {
  test.each([
    ["a Word document", "plan.docx", DOCX, () => docx(para("Goals", "Heading1") + para("grow") + para("Risks", "Heading1") + para("cost")), ["section Goals", "section Risks"]],
    ["a presentation", "deck.pptx", PPTX, () => pptx([{ title: "Intro", body: ["hello"] }, { title: "Numbers", body: ["42"] }]), ["slide 1: Intro", "slide 2: Numbers"]],
    ["a spreadsheet", "budget.xlsx", XLSX, () => xlsx([{ name: "Q1", rows: ['<c r="A1"><v>1</v></c>'] }, { name: "Q2", rows: ['<c r="A1"><v>2</v></c>'] }]), ["sheet Q1", "sheet Q2"]],
    ["a text file", "notes.md", "text/markdown", () => bytesOf("# One\nfirst\n# Two\nsecond"), ["section One", "section Two"]],
  ])("%s: pending at attach, ready after the drain, one unit per part", async (_name, name, mediaType, make, labels) => {
    const host = await open();
    const file = await attach(host, await session(host), name, mediaType, make());
    expect(file.ingestState).toBe("pending");
    const drained = await host.drain();
    expect(drained?.extraction).toMatchObject({ claimed: 1, ready: 1, units: labels.length });
    const [row] = await host.listFiles({ caller: ann, sessionId: file.sessionId });
    expect(row).toMatchObject({ ingestState: "ready", ingestError: null, unitCount: labels.length });
    expect((await unitsOf(host, file.id)).map((unit) => unit.label)).toEqual(labels);
  });

  test("a corrupt file ends failed with its code, the drain survives and the others are ready", async () => {
    const host = await open();
    const id = await session(host);
    const bad = await attach(host, id, "broken.docx", DOCX, bytesOf("not a zip"));
    const good = await attach(host, id, "ok.txt", "text/plain", bytesOf("fine"));
    expect((await host.drain())?.extraction).toMatchObject({ claimed: 2, ready: 1, failed: 1 });
    const rows = new Map((await host.listFiles({ caller: ann, sessionId: id })).map((row) => [row.id, row]));
    expect(rows.get(bad.id)).toMatchObject({ ingestState: "failed", ingestError: "corrupt", unitCount: 0 });
    expect(rows.get(good.id)).toMatchObject({ ingestState: "ready" });
    expect(await unitsOf(host, bad.id)).toEqual([]);
  });

  test("an old Office file is refused by design: unsupported", async () => {
    const host = await open();
    const file = await attach(host, await session(host), "old.doc", "application/msword", bytesOf("x"));
    await host.drain();
    expect((await host.listFiles({ caller: ann, sessionId: file.sessionId }))[0]).toMatchObject({ ingestState: "unsupported", ingestError: "unsupported" });
  });

  test("deleting the file removes its units, and so does deleting the session", async () => {
    const host = await open();
    const id = await session(host);
    const [one, two] = [await attach(host, id, "a.txt", "text/plain", bytesOf("alpha")), await attach(host, id, "b.txt", "text/plain", bytesOf("beta"))];
    await host.drain();
    expect(await unitsOf(host, one.id)).toHaveLength(1);
    await host.deleteFile({ caller: ann, fileId: one.id });
    expect(await unitsOf(host, one.id)).toEqual([]);
    expect(await unitsOf(host, two.id)).toHaveLength(1);
    await host.deleteSession({ caller: ann, sessionId: id });
    expect(await unitsOf(host, two.id)).toEqual([]);
  });

  test("a deleted file is not extracted", async () => {
    const host = await open();
    const id = await session(host);
    const file = await attach(host, id, "a.txt", "text/plain", bytesOf("alpha"));
    await host.deleteFile({ caller: ann, fileId: file.id });
    expect((await host.drain())?.extraction).toMatchObject({ claimed: 0 });
    expect(await unitsOf(host, file.id)).toEqual([]);
  });
});

describe("what is not ingested", () => {
  test.each([
    ["an image: no extractor takes it", {}, "pic.png", "image/png"],
    ["any file when no extractors are mounted", { extractors: undefined }, "a.txt", "text/plain"],
  ])("%s: skipped, and the drain has nothing to do", async (_name, options, name, mediaType) => {
    const host = await open(options as HostOptions);
    const file = await attach(host, await session(host), name, mediaType, bytesOf("x"));
    expect(file.ingestState).toBe("skipped");
    expect((await host.drain())?.extraction ?? null).toSatisfy((got: { claimed: number } | null) => got === null || got.claimed === 0);
  });

  test("files.ingest off on the session type skips documents", async () => {
    const host = await open();
    await host.withEnv((env) => updateSessionTypeSettings(env, { caller: ann, code: "chat", config: SessionConfigSchema.parse({ files: { ingest: false } }) }));
    expect((await attach(host, await session(host), "a.txt", "text/plain", bytesOf("x"))).ingestState).toBe("skipped");
  });
});

describe("the screen", () => {
  test.each([
    ["with a screen mounted, the text and the label go through it", (text: string) => text.toUpperCase(), "ready", ["ALPHA"]],
    ["a screen that throws makes the file failed", () => { throw new Error("screen down"); }, "failed", []],
  ])("%s", async (_name, screen, state, texts) => {
    const host = await open({ screen });
    const file = await attach(host, await session(host), "a.txt", "text/plain", bytesOf("alpha"));
    await host.drain();
    expect((await host.listFiles({ caller: ann, sessionId: file.sessionId }))[0]?.ingestState as string).toBe(state as string);
    expect((await unitsOf(host, file.id)).map((unit) => unit.text)).toEqual(texts);
  });

  test("with no screen mounted the text is stored as the file has it", async () => {
    const host = await open();
    const file = await attach(host, await session(host), "a.txt", "text/plain", bytesOf("Alpha Beta"));
    await host.drain();
    expect((await unitsOf(host, file.id)).map((unit) => unit.text)).toEqual(["Alpha Beta"]);
  });
});

describe("the host", () => {
  test("describes the extractors, reports them and the files by state in the doctor, and explains files.ingest", async () => {
    const host = await open({ tenant: "acme" });
    const id = await session(host);
    await attach(host, id, "broken.docx", DOCX, bytesOf("nope"));
    await attach(host, id, "ok.txt", "text/plain", bytesOf("fine"));
    await host.drain();
    expect(host.describe().extractors).toBe("default");
    expect(host.describe().seams.extractors).toBe("host-extractors");
    const report = await host.doctor();
    expect(report.files.ingest).toEqual({ extractors: "default", byState: expect.objectContaining({ ready: 1, failed: 1 }), failures: { corrupt: 1 } });
    expect(report.warnings.join(" ")).toContain("could not be extracted (corrupt: 1)");
    expect(await host.explain("files.ingest")).toMatchObject({ value: true, layer: "code" });
  });

  test("with no extractors the host says so and drain has nothing to do", async () => {
    const host = await open({ extractors: undefined });
    expect(host.describe().extractors).toBe("none");
    expect(await host.drain()).toBeNull();
    expect((await host.doctor()).files.ingest.extractors).toBe("none");
  });
});

describe("units are embedded", () => {
  const vectorsOf = (host: IHost, ids: string[]) => host.withEnv((env) => env.uow.vectors.ofOwners(VectorOwnerKind.FileUnit, ids));
  const doc = () => docx(para("Goals", "Heading1") + para("grow the pipeline") + para("Risks", "Heading1") + para("cost overruns"));

  test("the drain extracts, queues each unit, and embeds it through the existing drain", async () => {
    const host = await open({ embedding: { model: "fake:embed" } });
    const file = await attach(host, await session(host), "plan.docx", DOCX, doc());
    const drained = await host.drain();
    expect(drained?.extraction).toMatchObject({ ready: 1, units: 2 });
    expect(drained?.byKind.file_unit).toMatchObject({ claimed: 2, embedded: 2, failed: 0 });
    const units = await unitsOf(host, file.id);
    const vectors = await vectorsOf(host, units.map((unit) => unit.id));
    expect(vectors.map((vector) => [vector.ownerId, vector.sessionId, vector.tenant, vector.model]).sort()).toEqual(
      units.map((unit) => [unit.id, file.sessionId, "acme", "fake:embed"]).sort(),
    );
  });

  test("with no embedding the units are stored and nothing is queued", async () => {
    const host = await open();
    const file = await attach(host, await session(host), "plan.docx", DOCX, doc());
    await host.drain();
    const units = await unitsOf(host, file.id);
    expect(units).toHaveLength(2);
    expect(await host.withEnv((env) => env.uow.embeddingJobs.get(VectorOwnerKind.FileUnit, units[0]!.id))).toBeNull();
  });

  test("deleting the file takes its vectors and jobs, and a model change queues the units again", async () => {
    const host = await open({ embedding: { model: "fake:embed" } });
    const [one, two] = [await attach(host, await session(host), "a.txt", "text/plain", bytesOf("alpha")), await attach(host, await session(host), "b.txt", "text/plain", bytesOf("beta"))];
    await host.drain();
    const [unit] = await unitsOf(host, one.id);
    const [other] = await unitsOf(host, two.id);
    const queued = await host.withEnv((env) => requeueEmbeddings(env, "fake:embed-two", { kinds: [VectorOwnerKind.FileUnit] }));
    expect(queued).toBe(2);
    await host.deleteFile({ caller: ann, fileId: one.id });
    expect(await vectorsOf(host, [unit!.id])).toEqual([]);
    expect(await host.withEnv((env) => env.uow.embeddingJobs.get(VectorOwnerKind.FileUnit, unit!.id))).toBeNull();
    expect(await host.withEnv((env) => env.uow.embeddingJobs.get(VectorOwnerKind.FileUnit, other!.id))).toMatchObject({ model: "fake:embed-two", state: "pending" });
  });
});
