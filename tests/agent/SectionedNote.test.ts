import { describe, expect, test } from "bun:test";

import { continuedConversationPrompt, conversationPrompt, type AiAgentContext } from "@agent-harness/agent";
import { aiMessageWithTurnNotes, type AiTurnNote } from "@agent-harness/agent/TurnNote";
import { AiRole, aiMessageFromText, type AiMessage } from "@agent-harness/core/Messages";

const note = (text: string): AiTurnNote => ({ name: "system_reminder", text, idle: false, sections: { always: ["time"], idle: ["folders"] } });
const send = (text: string, history: readonly AiMessage[]): AiMessage => aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, "go"), history, note(text));
const told = (message: AiMessage): string => (message.content[0] as { text: string }).text;
const wrap = (text: string): string => `<note name="system_reminder">\n${text}\n</note>`;

describe("a sectioned note", () => {
  const first = "time: 1\nrepos:\n  - name: api\n    branch: main\nfolders: []";

  test.each([
    ["only the always section when nothing changed", "time: 2\nrepos:\n  - name: api\n    branch: main\nfolders: []", "time: 2"],
    ["a changed section whole", "time: 2\nrepos:\n  - name: api\n    branch: dev\nfolders: []", "time: 2\nrepos:\n  - name: api\n    branch: dev"],
  ])("tells %s", (_label, next, expected) => {
    expect(told(send(next, [send(first, [])]))).toBe(wrap(expected));
  });

  test("leaves out an idle section that was never told", () => {
    expect(told(send(first, []))).not.toContain("folders");
  });

  test("a replay merges the latest of every section", () => {
    const one = send("time: 1\nsession_id: s1", []);
    const two = send("time: 2\nsession_id: s1", [one]);
    const prompt = conversationPrompt({ system: null, messages: [one], availableSummaries: [], turn: { messages: [two] }, settings: {} } as unknown as AiAgentContext, undefined, { replayHistory: false });
    expect(prompt).toContain(wrap("time: 2\nsession_id: s1"));
    expect(continuedConversationPrompt({ turn: { messages: [two] } } as unknown as AiAgentContext)).not.toContain("session_id");
  });
});
