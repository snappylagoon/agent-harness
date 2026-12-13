import { describe, expect, test } from "bun:test";
import { classifyPaste, fileBlockReason, PasteDecisionKind, pastedTextOf, snapshotPaste, stageFile } from "@agent-harness/app/features/chat/ComposerPaste";
import { fileKey } from "@agent-harness/app/features/chat/SendSteps";

describe("adaptive paste classification", () => {
  test("a mixed long paste preserves each file before the generated text attachment", () => {
    const files = [new File(["one"], "one.png", { type: "image/png" }), new File(["two"], "two.png", { type: "image/png" })];
    const result = classifyPaste({ text: "x".repeat(2501), files, hasOtherContent: true }, []);
    expect(result.kind).toBe(PasteDecisionKind.Attachments);
    expect(result.notice).toBeNull();
    expect(result.files.map((file) => file.name)).toEqual(["one.png", "two.png", "pasted-text.txt"]);
  });
  test.each([
    [undefined, false], [{ input: { modalities: ["text"] } }, true],
    [{ input: { modalities: ["image"], limits: { image: { formats: ["image/jpeg"] } } } }, true],
    [{ input: { modalities: ["image"], limits: { image: { maxBytes: 1 } } } }, true],
  ])("known file limits are advisory; capabilities %j", (capabilities, blocked) => {
    expect(fileBlockReason(new File(["bytes"], "image.png", { type: "image/png" }), capabilities) !== null).toBe(blocked);
  });
  test.each([
    ["empty", "", false], ["below", "x".repeat(2499), false], ["equal", "x".repeat(2500), false], ["above", "x".repeat(2501), true],
    ["astral equal", "😀".repeat(2500), false], ["astral above", "😀".repeat(2501), true],
    ["100 lines", "\n".repeat(99), false], ["101 lines", "\n".repeat(100), true],
  ])("%s", (_label, text, attached) => {
    expect(classifyPaste({ text: text as string, files: [], hasOtherContent: false }, []).kind).toBe(attached ? PasteDecisionKind.Attachments : PasteDecisionKind.NativeInline);
  });

  test("normalizes newlines without rewriting Unicode, whitespace or code", async () => {
    const text = "é e\u0301\t漢字 😀\r\n\r" + "x".repeat(2501);
    const result = classifyPaste({ text, files: [], hasOtherContent: true }, ["pasted-text.txt"]);
    expect(result.kind).toBe(PasteDecisionKind.Attachments);
    const file = result.files[0]!;
    expect(file.name).toBe("pasted-text-2.txt");
    expect(await file.text()).toBe(text.replace(/\r\n?/g, "\n"));
    expect(pastedTextOf(stageFile(file))).toBe(await file.text());
  });

  test.each(["\ud800" + "x".repeat(2501), "x".repeat(2501)])("inline override / malformed text remains native", (text) => {
    expect(classifyPaste({ text, files: [], hasOtherContent: false }, [], true).kind).toBe(PasteDecisionKind.NativeInline);
    if (text.startsWith("\ud800")) expect(classifyPaste({ text, files: [], hasOtherContent: false }, []).kind).toBe(PasteDecisionKind.NativeInline);
  });

  test("snapshots overlapping file views once and preserves mixed plain text and distinct images", () => {
    const first = new File(["first"], "image.png", { type: "image/png" });
    const second = new File(["other"], "image.png", { type: "image/png" });
    const snapshot = snapshotPaste({ items: [first, second].map((file) => ({ kind: "file", getAsFile: () => file })), files: [first, second], getData: () => "caption", types: ["text/plain", "text/html"] } as unknown as DataTransfer);
    expect(snapshot.files).toEqual([first, second]);
    const result = classifyPaste(snapshot, []);
    expect(result.kind).toBe(PasteDecisionKind.NativeInline);
    expect(result.files).toHaveLength(2);
    expect(fileKey(stageFile(first))).not.toBe(fileKey(stageFile(first)));
  });

  test("falls back to files and reports HTML-only without reading resources", () => {
    const file = new File(["data"], "file.txt");
    const result = snapshotPaste({ items: [], files: [file], getData: () => "", types: [] } as unknown as DataTransfer);
    expect(result.files).toEqual([file]);
    expect(classifyPaste({ text: "", files: [], hasOtherContent: true }, []).kind).toBe(PasteDecisionKind.Unsupported);
  });
});
