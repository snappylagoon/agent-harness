import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { SearchMode } from "@agent-harness/core/SearchMode";
import { DOCX, PDF, PPTX, XLSX } from "@agent-harness/plugin-extractors";
import { ATTACHMENT_LIST, ATTACHMENT_READ } from "@agent-harness/sessions/FileTools";
import { FileIngestState } from "@agent-harness/sessions/records/File";
import { HistorySource } from "@agent-harness/sessions/services/SessionHistorySearch";

import { assertJournal } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import type { ExpectedEvent } from "../support/Manifest";
import { askAndWait, live, newSession, openLiveHost, toolCalls } from "./Live";
import type { LiveHost } from "./Live";
import { docxWith, fixtureBytes, markerOf, pdfWith, pptxWith, xlsxWith } from "./Fixtures";

// G12: PDF, docx, pptx and xlsx are ingested (the extractor's units, stored and searchable), the model reads a unit range with attachment_read, and
// a corrupt or unsupported file ends in its own state without breaking the turn. `ready` is the host's done state of an ingestion.

const K = AiAgentEventKind;

const readEvents: readonly ExpectedEvent[] = [
  { kind: K.ToolStarted, min: 1 },
  { kind: K.ToolResult, min: 1 },
  { kind: K.TurnEnded, min: 1 },
];
const manifestOf = (events: readonly ExpectedEvent[]) => defineManifest({ id: "G12", tier: "live", cost: "cents", lane: "parallel", events });
export const manifest = manifestOf(readEvents);

let shell: LiveHost | null = null;
const live_ = (): LiveHost => shell as LiveHost;

describe.skipIf(!live)(goldenLabel("G12"), () => {
  beforeAll(async () => {
    shell = await openLiveHost();
  });
  afterAll(async () => {
    await shell?.dispose();
  });

  const attach = async (sessionId: string, name: string, mediaType: string, data: Uint8Array) =>
    await live_().host.attach({ caller: live_().caller, sessionId, name, mediaType, data });
  const row = async (sessionId: string, fileId: string) => (await live_().host.listFiles({ caller: live_().caller, sessionId })).find((one) => one.id === fileId)!;

  test.each([
    ["pdf", "report.pdf", PDF, pdfWith],
    ["docx", "report.docx", DOCX, docxWith],
    ["pptx", "report.pptx", PPTX, pptxWith],
    ["xlsx", "report.xlsx", XLSX, xlsxWith],
  ])("%s: ingested, found by search, read by the model with attachment_read", async (_name, fileName, mediaType, make) => {
    const { host, caller } = live_();
    const marker = markerOf("zq");
    const { sessionId } = await newSession(live_());
    const file = await attach(sessionId, fileName, mediaType, make(marker));
    expect(file.ingestState).toBe(FileIngestState.Pending);
    await host.drain();
    const done = await row(sessionId, file.id);
    expect(done).toMatchObject({ ingestState: FileIngestState.Ready, ingestError: null });
    expect(done.unitCount).toBeGreaterThanOrEqual(1);

    // the unit holds the unique marker (the call session op search makes; a marker is found by its characters, so grep)
    const found = await host.searchHistory({ caller, mode: SearchMode.Grep, pattern: marker, sources: [HistorySource.FileUnits] });
    expect(JSON.stringify(found.hits)).toContain(marker);

    // the model reads the first unit with attachment_read
    const out = await askAndWait(live_(), sessionId, `Use ${ATTACHMENT_LIST} to find the attached document, then use ${ATTACHMENT_READ} with unit 0 and to_unit 0 to read it, and tell me the reference code it holds.`);
    expect(out.state).toBe("final_answer");
    const reads = (await toolCalls(live_(), sessionId)).filter((call) => call.name === ATTACHMENT_READ);
    expect(reads.some((call) => call.state === "succeeded" && call.output.includes(marker))).toBe(true);
    expect(out.answer).toContain(marker); // loose
    await assertJournal({ host, caller, sessionIds: [sessionId], manifest });
  }, 150_000);

  test("a corrupt PDF ends failed with its code and the turn still ends final_answer", async () => {
    const { host, caller } = live_();
    const { sessionId } = await newSession(live_());
    const file = await attach(sessionId, "broken.pdf", PDF, await fixtureBytes("corrupt.pdf"));
    await host.drain();
    expect(await row(sessionId, file.id)).toMatchObject({ ingestState: FileIngestState.Failed, ingestError: "corrupt", unitCount: 0 });
    expect((await askAndWait(live_(), sessionId, "Reply with the single word: ready.")).state).toBe("final_answer");
    await assertJournal({ host, caller, sessionIds: [sessionId], manifest: manifestOf([{ kind: K.TurnEnded, min: 1 }]) });
  }, 120_000);

  test("an old .doc is unsupported by design", async () => {
    const { sessionId } = await newSession(live_());
    const file = await attach(sessionId, "old.doc", "application/msword", await fixtureBytes("legacy.doc"));
    await live_().host.drain();
    expect(await row(sessionId, file.id)).toMatchObject({ ingestState: FileIngestState.Unsupported, ingestError: "unsupported", unitCount: 0 });
  }, 60_000);
});
