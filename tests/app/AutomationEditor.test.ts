import { describe, expect, test } from "bun:test";
import { editSource } from "@agent-harness/app/features/automation/Source";
import { dirty, EditorEvent, EditorPhase, editorTransition, type EditorState } from "@agent-harness/app/features/automation/Editor";
import type { AutomationScriptDocument } from "@agent-harness/client-sdk";

const document: AutomationScriptDocument = { id: "a", sessionId: "s", name: "Fixture", source: "// exact\r\n", sourceSha256: "a".repeat(64), revision: 1, manifest: { apiVersion: 1, language: "typescript" }, createdAt: "2026-12-13T00:00:00.000Z", updatedAt: "2026-12-13T00:00:00.000Z" };
describe("textarea byte identity", () => {
  test.each([
    ["unchanged mixed newlines", "a\r\nb\rc\n", "a\nb\nc\n", "a\r\nb\rc\n"],
    ["CRLF edit", "a\r\nb\r\n", "a\nchanged\n", "a\r\nchanged\r\n"],
    ["mixed newline edit preserves untouched separators", "a\r\nb\nc\r\n", "a\nb!\nc\n", "a\r\nb!\nc\r\n"],
    ["Unicode and NUL", "😀\0\r\na", "😀\0\na!", "😀\0\r\na!"],
  ])("%s", (_label, source, value, expected) => expect(editSource(source!, value!)).toBe(expected));
});

describe("automation editor transitions", () => {
  const opened = (): EditorState => editorTransition({ phase: EditorPhase.Loading, request: 1 }, { type: EditorEvent.Loaded, request: 1, document, historical: false, latestRevision: 1 });
  test("a conflict retains exact draft and base revision", () => {
    let state = opened();
    if (state.phase !== EditorPhase.Draft) throw new Error("fixture");
    state = editorTransition(state, { type: EditorEvent.Change, draft: { ...state.draft, source: "my draft\r\n" } });
    expect(dirty(state)).toBe(true);
    state = editorTransition(state, { type: EditorEvent.Save, request: 2 });
    state = editorTransition(state, { type: EditorEvent.Failed, request: 2, message: "conflict", conflict: true });
    expect(state).toMatchObject({ phase: EditorPhase.Conflict, base: { revision: 1 }, draft: { source: "my draft\r\n" } });
  });
  test.each([EditorEvent.Loaded, EditorEvent.Saved, EditorEvent.Failed, EditorEvent.Deleted])("late %s cannot replace a newer request", (type) => {
    const state: EditorState = { phase: EditorPhase.Loading, request: 3 };
    const event = type === EditorEvent.Loaded ? { type, request: 1, document, historical: false, latestRevision: 1 } : type === EditorEvent.Saved ? { type, request: 1, document } : type === EditorEvent.Failed ? { type, request: 1, message: "old", conflict: false } : { type, request: 1 };
    expect(editorTransition(state, event)).toBe(state);
  });
  test("history is read-only and refuses save/delete transitions", () => {
    const state: EditorState = { phase: EditorPhase.History, document, latestRevision: 2 };
    expect(editorTransition(state, { type: EditorEvent.Save, request: 1 })).toBe(state);
    expect(editorTransition(state, { type: EditorEvent.ConfirmDelete })).toBe(state);
  });
  test("permission refusal returns to the intact editable revision", () => {
    let state = editorTransition(opened(), { type: EditorEvent.ConfirmDelete });
    state = editorTransition(state, { type: EditorEvent.Delete, request: 2 });
    state = editorTransition(state, { type: EditorEvent.Failed, request: 2, message: "Admin permission required", conflict: false });
    expect(state).toMatchObject({ phase: EditorPhase.Draft, base: { revision: 1 }, draft: { source: document.source }, problem: "Admin permission required" });
    expect(editorTransition(state, { type: EditorEvent.Failed, request: 2, message: "late failure", conflict: true })).toBe(state);
  });
});
