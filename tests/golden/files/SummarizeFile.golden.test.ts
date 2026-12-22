import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { transcript } from "@agent-harness/core/operations/Inputs";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { fileRefOf } from "@agent-harness/sessions/services";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";

import { assertJournal } from "../support/JournalVerifier";
import type { JournalLine } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { aspect, BEDROCK_MODELS } from "../support/Settings";
import { askAndWait, live, newSession, openLiveHost } from "./Live";
import type { LiveHost } from "./Live";
import { fixtureBytes, NOTES_MARKER } from "./Fixtures";


const K = AiAgentEventKind;
const SUMMARY_OP = OPERATIONS["summaries.session"].id;

export const manifest = defineManifest({
  id: "G13",
  tier: "live",
  cost: "cents",
  lane: "parallel",
  events: [{ kind: K.TurnEnded, min: 2 }],
  runs: [{ operation: SUMMARY_OP, status: OperationRunStatus.Ok, min: 1 }],
});

let shell: LiveHost | null = null;

describe.skipIf(!live)(goldenLabel("G13"), () => {
  beforeAll(async () => {
    shell = await openLiveHost();
    const { host, caller } = shell;
    const operations = { compaction: aspect.compaction(), summaries: { ...aspect.summaries(), executors: [{ endpoint: ENDPOINT_KINDS.Chat, model: BEDROCK_MODELS.Haiku45 }] } };
    await host.withEnv((env) => updateSessionTypeSettings(env, { caller, code: "chat", config: SessionConfigSchema.parse({ operations }) }));
  });
  afterAll(async () => {
    await shell?.dispose();
  });

  test("the summary run is ok, and its transcript names the attachment without its content", async () => {
    const own = shell as LiveHost;
    const { host, caller } = own;
    const { sessionId } = await newSession(own);
    const notes = await host.attach({ caller, sessionId, name: "notes.txt", mediaType: "text/plain", data: await fixtureBytes("notes.txt") });
    const message = AiMessageSchema.parse({ role: AiRole.USER, content: [{ kind: "text", text: "Here are my meeting notes. What are they about?" }, fileRefOf(notes)] });
    expect((await host.generate({ caller, sessionId, message } as never)).turn.state).toBe("final_answer");
    expect((await askAndWait(own, sessionId, "Thanks. Reply with the single word: noted.")).state).toBe("final_answer");

    const out = await host.runSessionOperation({ caller, sessionId, operation: SUMMARY_OP });
    expect(out.run).toMatchObject({ operation: SUMMARY_OP, status: OperationRunStatus.Ok });

    const turns = (await host.listTurns({ caller, sessionId })).items;
    const lines: JournalLine[] = [];
    for await (const line of host.streamTurnTrace({ caller, sessionId, turnId: turns.at(-1)!.id, includeDeltas: false })) {
      lines.push({ c: String(line.c), e: line.e });
    }
    const requested = lines.find((line) => line.e["kind"] === K.ModelRequested);
    const messages = (requested?.e["context"] as { messages: unknown[] }).messages.map((one) => AiMessageSchema.parse(one));
    const attaching = messages.filter((one) => one.content.some((part) => part.kind === "file"));
    expect(attaching).toHaveLength(1);
    const prompt = transcript(attaching);
    expect(prompt).toContain("(attached the file notes, text/plain)");
    expect(prompt).not.toContain(NOTES_MARKER);
    expect(prompt).not.toContain("Meeting notes");

    await assertJournal({ host, caller, sessionIds: [sessionId], manifest });
  }, 180_000);
});
