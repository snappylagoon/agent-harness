import { goldenLabel } from "../support/Titles";
import { afterEach, describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { fileRefOf } from "@agent-harness/sessions/services";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { TRACE_PROBLEM, assertJournal } from "../support/JournalVerifier";
import type { JournalLine } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { live, newSession, openLiveHost } from "./Live";
import type { LiveHost } from "./Live";
import { editDistance, nonceWord, pngOfWord } from "./Fixtures";

// G11: an image is read by a Claude model; the stored model.requested keeps the file REFERENCE, never the bytes; the same image sent to a
// text-only model ends file_unsupported. The word in the answer is a loose check; the structure (events, the stored request) decides.

const K = AiAgentEventKind;
const MAX_MISREAD_LETTERS = 3;

/** Bedrock, text only in the catalogue (`tests/fixtures/model-catalogue/golden-addresses.json`: modalities ["text"]). */
const TEXT_ONLY_MODEL = "bedrock-eu-north:deepseek.v3.2";

export const manifest = defineManifest({
  id: "G11",
  tier: "live",
  cost: "cents",
  lane: "parallel",
  events: [
    { kind: K.ModelRequested, min: 1 },
    { kind: K.TurnEnded, min: 1 },
  ],
});

const opened: LiveHost[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((shell) => shell.dispose()));
});

/** The word as a PNG attached to a new session, and one message that carries the file reference. */
async function sendPicture(shell: LiveHost, word: string) {
  const { host, caller } = shell;
  const { sessionId } = await newSession(shell);
  const png = pngOfWord(word, 20);
  const file = await host.attach({ caller, sessionId, name: "word.png", mediaType: "image/png", data: png.bytes });
  const message = AiMessageSchema.parse({
    role: AiRole.USER,
    content: [{ kind: "text", text: "The picture shows six random capital letters, not a real word. Reply with exactly those six letters, nothing else." }, fileRefOf(file)],
  });
  const out = await host.generate({ caller, sessionId, message } as never);
  return { sessionId, file, png, out };
}

async function traceOf(shell: LiveHost, sessionId: string): Promise<JournalLine[]> {
  const lines: JournalLine[] = [];
  for (const turn of (await shell.host.listTurns({ caller: shell.caller, sessionId })).items) {
    for await (const line of shell.host.streamTurnTrace({ caller: shell.caller, sessionId, turnId: turn.id, includeDeltas: false })) {
      lines.push({ c: String(line.c), e: line.e });
    }
  }
  return lines;
}

describe.skipIf(!live)(goldenLabel("G11"), () => {
  test("a Claude model reads the word, and the stored request keeps the reference, not the bytes", async () => {
    const shell = await openLiveHost({ model: BEDROCK_MODELS.Haiku45 });
    opened.push(shell);
    const word = nonceWord();
    const { sessionId, file, png, out } = await sendPicture(shell, word);
    expect(out.turn.state).toBe("final_answer");
    // loose: the model's reading of block letters may take a letter for a look-alike, so the word is matched by edit distance
    expect(editDistance(aiAgentResponseOutputText(out.response).trim().toUpperCase(), word)).toBeLessThanOrEqual(MAX_MISREAD_LETTERS);

    const lines = await traceOf(shell, sessionId);
    expect(lines.map((line) => String(line.e["kind"]))).not.toContain(K.ModelFailed);
    const requested = lines.filter((line) => line.e["kind"] === K.ModelRequested).map((line) => JSON.stringify(line.e["context"]));
    expect(requested.length).toBeGreaterThanOrEqual(1);
    for (const stored of requested) {
      expect(stored).toContain(file.id);
      expect(stored).toContain("stored_file");
      expect(stored).not.toContain("data:image");
      expect(stored).not.toContain(Buffer.from(png.bytes).toString("base64").slice(0, 64));
    }
    await assertJournal({ host: shell.host, caller: shell.caller, sessionIds: [sessionId], manifest });
  }, 120_000);

  test("the same image sent to a text-only model ends file_unsupported", async () => {
    const shell = await openLiveHost({ model: TEXT_ONLY_MODEL });
    opened.push(shell);
    const sent = await sendPicture(shell, nonceWord());
    expect(sent.out.turn.state).not.toBe("final_answer");
    const failed = (await traceOf(shell, sent.sessionId)).filter((line) => line.e["kind"] === K.ModelFailed);
    expect(failed.map((line) => (line.e["error"] as { code?: string }).code)).toEqual([AiErrorCode.FileUnsupported]);

    // the one allowed failure of the file: the model call was refused, so the turn did not end completed (plan section 3, item 8)
    const session = sent.sessionId;
    await assertJournal({
      host: shell.host,
      caller: shell.caller,
      sessionIds: [session],
      manifest: defineManifest({ id: "G11", tier: "live", cost: "cents", lane: "parallel", events: [{ kind: K.ModelFailed, min: 1 }] }),
      allow: [
        { kind: K.ModelFailed, session, reason: "an image sent to a text-only model: file_unsupported is the expected answer" },
        { kind: K.TurnEnded, session, reason: "the turn ends failed because its model call was refused" },
        { kind: SessionEventKind.TurnPersisted, session, reason: "the failed turn keeps its error code" },
        { kind: TRACE_PROBLEM, field: "problem", value: "model_call_count", session, reason: "the refused call is a step of the turn and never a model response of the trace" },
      ],
    });
  }, 120_000);
});
