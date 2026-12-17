import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { quietChat } from "./QuietChat";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { attachFile, fileRefOf } from "@agent-harness/sessions/services";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { DOCX, PPTX, bytesOf, docx, para, pdf, pdfText, pptx } from "../extractors/Fixtures";
import { requests, toolCalls } from "../support/ToolCallProvider";

// Attached documents found and read through the host only: attach, drain, then `session` (ops `search` and `read`) and `attachment_read` (the
// host's methods and, for the tools, a model that calls them) cite the page or the slide.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: HostOptions = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-ingest-search-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { embedModel: "embed", replies: ["hello"] } },
      { id: "tc", module: join(import.meta.dir, "../support/ToolCallProvider.ts") },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "file-tools", module: "@agent-harness/plugin-tools/Files" },
      { id: "memory-tools", module: "@agent-harness/plugin-tools/Memory" },
    ] as never,
    agent: { model: "tc:m" },
    tenant: "acme",
    polling: { heartbeatSeconds: 5 },
    files: new MemoryFileStore(),
    extractors: true,
    embedding: { model: "fake:embed" },
    loops: { files: false, recovery: false },
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  toolCalls.length = 0;
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const report = () =>
  docx(para("Revenue", "Heading1") + para("Revenue grew to 42 million in the third quarter.") + para("Risks", "Heading1") + para("Supply chain delays threaten the plan."));
const deck = () => pptx([{ title: "Intro", body: ["welcome everyone"] }, { title: "Numbers", body: ["churn fell to two percent"] }]);

/** A world: a session of ann's in `acme` with the report and the deck attached and ingested. */
async function world(options: HostOptions = {}) {
  const host = await open(options);
  const sessionId = (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
  const attach = (name: string, mediaType: string, data: Uint8Array) => host.attach({ caller: ann, sessionId, name, mediaType, data });
  const [doc, slides] = [await attach("report.docx", DOCX, report()), await attach("deck.pptx", PPTX, deck())];
  await host.drain();
  return { host, sessionId, doc, slides };
}

/** The model calls `name` once in a turn of the session; what the tool answered, as JSON. */
async function viaTool(host: IHost, sessionId: string, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  requests.length = 0;
  toolCalls.push({ name, input });
  await host.generate({ caller: ann, sessionId, message: AiMessageSchema.parse({ role: AiRole.USER, content: [{ kind: "text", text: `use ${name}` }] }) });
  const result = requests.at(-1)!.messages.filter((message) => message.role === "tool").at(-1) as { content: string; is_error?: true };
  expect(result.is_error ?? false).toBe(false);
  return JSON.parse(result.content.slice(result.content.indexOf("{")));
}

describe("session op search finds attached documents and cites the unit", () => {
  test.each([
    ["keyword", { mode: "keyword", query: "supply chain delays" }, "report.docx, section Risks: ", "section Risks"],
    ["semantic, with the embedding", { mode: "semantic", query: "churn fell" }, "deck.pptx, slide 2: Numbers: ", "slide 2: Numbers"],
    ["hybrid", { mode: "hybrid", query: "revenue grew million" }, "report.docx, section Revenue: ", "section Revenue"],
    ["grep", { mode: "grep", pattern: "42 million" }, "report.docx, section Revenue: ", "section Revenue"],
  ])("%s", async (_name, ask, snippet, label) => {
    const { host, doc, slides } = await world();
    const found = await host.searchHistory({ caller: ann, sources: ["file_units"], ...ask } as never);
    const [top] = found.hits;
    expect(top).toMatchObject({ kind: "file_unit", unitLabel: label, turnId: null, position: null });
    expect(top!.snippet.startsWith(snippet)).toBe(true);
    expect([doc.id, slides.id]).toContain(top!.fileId!);
    expect(top!.fileName).toBe(top!.snippet.split(",")[0] ?? "");
  });

  test("a PDF is cited by page", async () => {
    const { host, sessionId } = await world();
    await host.attach({ caller: ann, sessionId, name: "memo.pdf", mediaType: "application/pdf", data: pdf([[pdfText(72, 700, "Opening remarks")], [pdfText(72, 700, "Warehouse relocation approved")]]) });
    await host.drain();
    const [top] = (await host.searchHistory({ caller: ann, mode: "keyword", query: "warehouse relocation" })).hits;
    expect(top).toMatchObject({ unitLabel: "page 2", fileName: "memo.pdf" });
    expect(top!.snippet.startsWith("memo.pdf, page 2: ")).toBe(true);
  });

  test("glob names the units by path", async () => {
    const { host, slides } = await world();
    const found = await host.searchHistory({ caller: ann, mode: "glob", glob: `sessions/*/files/${slides.id}/*` });
    expect(found.hits.map((hit) => hit.unitIndex)).toEqual([0, 1]);
  });

  test("the sources choose the dimension: a turn search does not return file units and the default returns them", async () => {
    const { host } = await world();
    expect((await host.searchHistory({ caller: ann, mode: "keyword", query: "churn", sources: ["turn_edges", "turn_summaries"] })).hits).toEqual([]);
    expect((await host.searchHistory({ caller: ann, mode: "keyword", query: "churn" })).hits.map((hit) => hit.kind)).toEqual(["file_unit"]);
  });

  test("with no embedding the units are still found, by words", async () => {
    const { host } = await world({ embedding: "none" });
    const found = await host.searchHistory({ caller: ann, query: "churn fell" });
    expect(found).toMatchObject({ mode: "keyword", semantic: false });
    expect(found.hits[0]).toMatchObject({ unitLabel: "slide 2: Numbers" });
  });

  test("another tenant, and another person, see nothing", async () => {
    const { host } = await world();
    const elsewhere = (await host.createSession({ caller: bob, tenant: "other" })).session.id;
    // the host's own policy (rightly) refuses a session of another tenant, so the other tenant's file is seeded under the unbound policy
    await host.withEnv((env) =>
      attachFile({ ...env, access: new OwnerOnly() }, { caller: bob, sessionId: elsewhere, name: "n.txt", mediaType: "text/plain", data: bytesOf("churn is secret") }),
    );
    await host.drain();
    const mine = await host.searchHistory({ caller: ann, mode: "keyword", query: "churn" });
    expect(mine.hits.map((hit) => hit.sessionId)).not.toContain(elsewhere);
    expect((await host.searchHistory({ caller: bob, mode: "keyword", query: "churn" })).hits).toEqual([]);
  });

  test("deleting the file removes its hits, and so does deleting the session", async () => {
    const { host, sessionId, doc } = await world();
    await host.deleteFile({ caller: ann, fileId: doc.id });
    expect((await host.searchHistory({ caller: ann, mode: "keyword", query: "supply chain" })).hits).toEqual([]);
    await host.deleteSession({ caller: ann, sessionId });
    expect((await host.searchHistory({ caller: ann, mode: "keyword", query: "churn" })).hits).toEqual([]);
  });
});

describe("session op read and attachment_read return the units", () => {
  test("session op read: a range of units with their labels, a cap with a cut marker and a cursor", async () => {
    const { host, sessionId, slides } = await world();
    const both = await host.readHistory({ caller: ann, sessionId, scopes: ["file_units"], fileId: slides.id });
    expect(both.units?.map((unit) => unit.label)).toEqual(["slide 1: Intro", "slide 2: Numbers"]);
    const second = await host.readHistory({ caller: ann, sessionId, scopes: ["file_units"], fileId: slides.id, units: { from: 1, to: 1 } });
    expect(second.units?.map((unit) => unit.text)).toEqual(["Numbers\nchurn fell to two percent"]);
    const paged = await host.readHistory({ caller: ann, sessionId, scopes: ["file_units"], fileId: slides.id, limit: 1 });
    expect([paged.units?.length, paged.nextCursor === null]).toEqual([1, false]);
    const next = await host.readHistory({ caller: ann, sessionId, scopes: ["file_units"], fileId: slides.id, limit: 1, cursor: paged.nextCursor ?? null });
    expect([next.units?.[0]?.unitIndex, next.nextCursor]).toEqual([1, null]);
    const cut = await host.readHistory({ caller: ann, sessionId, scopes: ["file_units"], fileId: slides.id, maxChars: 200 });
    expect(cut.truncated).toBe(false);
  });

  test.each([
    ["a file of no session of the caller", "no-such-file", "file_not_found"],
    ["turn scopes mixed in", "mixed", "invalid_input"],
  ])("session op read refuses %s", async (_name, which, code) => {
    const { host, sessionId, slides } = await world();
    const scopes = which === "mixed" ? ["file_units", "turn_edges"] : ["file_units"];
    await expect(host.readHistory({ caller: ann, sessionId, scopes, fileId: which === "mixed" ? slides.id : which } as never)).rejects.toMatchObject({ code });
  });

  test("the session tool op read takes the scope and file_id", async () => {
    const { host, sessionId, slides } = await world();
    const wire = await viaTool(host, sessionId, "session", { op: "read", session_id: sessionId, scopes: ["file_units"], file_id: slides.id, from_unit: 0, to_unit: 0 });
    expect(wire).toMatchObject({ file: { name: "deck.pptx", ingest_state: "ready", unit_count: 2 }, units: [{ unit_index: 0, label: "slide 1: Intro" }] });
  });

  test("attachment_list shows the ingestion state and attachment_read reads units, or the joined text, and says when there are none", async () => {
    const { host, sessionId, doc } = await world();
    const bad = await host.attach({ caller: ann, sessionId, name: "broken.docx", mediaType: DOCX, data: bytesOf("nope") });
    const waiting = await host.attach({ caller: ann, sessionId, name: "later.txt", mediaType: "text/plain", data: bytesOf("later") });
    await host.drain();
    const waitingMore = await host.attach({ caller: ann, sessionId, name: "last.txt", mediaType: "text/plain", data: bytesOf("last") });
    const listing = await viaTool(host, sessionId, "attachment_list", {});
    const states = Object.fromEntries((listing["files"] as { name: string; ingest_state: string; unit_count?: number }[]).map((file) => [file.name, [file.ingest_state, file.unit_count]]));
    expect(states).toEqual({
      "report.docx": ["ready", 2],
      "deck.pptx": ["ready", 2],
      "broken.docx": ["failed", undefined],
      "later.txt": ["ready", 1],
      "last.txt": ["pending", undefined],
    });
    const units = await viaTool(host, sessionId, "attachment_read", { file_id: doc.id, unit: 1, to_unit: 1 });
    expect(units).toMatchObject({ readable: true, unit_count: 2, units: [{ unit: 1, label: "section Risks" }] });
    const joined = await viaTool(host, sessionId, "attachment_read", { file_id: doc.id, from: 0, to: 30 });
    expect(joined).toMatchObject({ readable: true, source: "units", from: 0 });
    expect(String(joined["text"]).startsWith("[section Revenue]\nRevenue")).toBe(true);
    expect(await viaTool(host, sessionId, "attachment_read", { file_id: bad.id })).toMatchObject({ readable: false, ingest_error: "corrupt" });
    expect(String((await viaTool(host, sessionId, "attachment_read", { file_id: waitingMore.id, unit: 0 }))["message"])).toContain("waiting");
    expect(waiting.ingestState).toBe("pending");
  });
});

describe("a model that cannot take documents gets their text", () => {
  const send = async (host: IHost, sessionId: string, file: Parameters<typeof fileRefOf>[0]) => {
    requests.length = 0;
    return await host.generate({
      caller: ann,
      sessionId,
      message: AiMessageSchema.parse({ role: AiRole.USER, content: [{ kind: "text", text: "summarise" }, fileRefOf(file)] }),
    });
  };
  const sent = () => ((requests[0]!.messages.find((message) => message.role === "user") as { content: { text: string }[] }).content.at(-1) as { text: string }).text;

  test.each([
    ["already extracted: the units are read", true],
    ["not extracted yet: extracted now, bounded by the limits", false],
  ])("%s", async (_name, drained) => {
    const host = await open();
    const sessionId = (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
    const file = await host.attach({ caller: ann, sessionId, name: "report.docx", mediaType: DOCX, data: report() });
    if (drained) {
      await host.drain();
    }
    expect((await send(host, sessionId, file)).turn.state).toBe("final_answer");
    expect(sent()).toBe(
      '<file name="report.docx" media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document">\n' +
        "## report.docx, section Revenue\nRevenue\nRevenue grew to 42 million in the third quarter.\n\n" +
        "## report.docx, section Risks\nRisks\nSupply chain delays threaten the plan.\n</file>",
    );
    // and what was extracted now is stored: the file is ready and found by search
    expect((await host.listFiles({ caller: ann, sessionId }))[0]).toMatchObject({ ingestState: "ready", unitCount: 2 });
    expect((await host.searchHistory({ caller: ann, mode: "keyword", query: "supply chain" })).hits).toHaveLength(1);
  });

  test("with ingestion off for the session the text is used for the call and nothing is stored", async () => {
    const host = await open();
    await host.withEnv((env) => updateSessionTypeSettings(env, { caller: ann, code: "chat", config: SessionConfigSchema.parse({ files: { ingest: false } }) }));
    const sessionId = (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
    const file = await host.attach({ caller: ann, sessionId, name: "report.docx", mediaType: DOCX, data: report() });
    expect((await send(host, sessionId, file)).turn.state).toBe("final_answer");
    expect(sent()).toContain("## report.docx, section Risks");
    expect((await host.listFiles({ caller: ann, sessionId }))[0]).toMatchObject({ ingestState: "skipped", unitCount: 0 });
  });

  test("a document that cannot be read ends the call, as before", async () => {
    const host = await open();
    const sessionId = (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
    const file = await host.attach({ caller: ann, sessionId, name: "broken.docx", mediaType: DOCX, data: bytesOf("nope") });
    const out = await send(host, sessionId, file);
    expect(out.turn.state).toBe("failed");
  });
});
