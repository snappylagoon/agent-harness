import { describe, expect, test } from "bun:test";
import { PreviewShape, previewEntries, previewable, reconcileUrls } from "@agent-harness/app/features/chat/AttachmentPreviewState";

const chip = (id: string, type: string) => ({ id, file: { type } });

describe("which attachments get a preview", () => {
  test.each([
    ["image/png", true], ["image/jpeg", true], ["IMAGE/WEBP; q=1", true], ["image/svg+xml", false], ["text/plain", false], ["", false],
  ])("%s -> %p", (type, expected) => {
    expect(previewable({ type })).toBe(expected);
  });
});

describe("the row", () => {
  test("every attachment keeps its number over images and other files", () => {
    const row = previewEntries([chip("a", "text/plain"), chip("b", "image/png"), chip("c", "image/gif")]);
    expect(row.map((entry) => [entry.index, entry.shape])).toEqual([[1, PreviewShape.Chip], [2, PreviewShape.Thumbnail], [3, PreviewShape.Thumbnail]]);
  });
});

describe("object URLs", () => {
  test("keeps the URL of a thumbnail that stays, makes one for a new image, revokes the one that left", () => {
    const made: string[] = [];
    const revoked: string[] = [];
    const make = (item: { id: string }) => { made.push(item.id); return `blob:${item.id}`; };
    const first = reconcileUrls(new Map(), [chip("a", "image/png"), chip("b", "image/png"), chip("t", "text/plain")], make, (url) => revoked.push(url));
    expect([...first.keys()]).toEqual(["a", "b"]);
    const second = reconcileUrls(first, [chip("b", "image/png"), chip("c", "image/png")], make, (url) => revoked.push(url));
    expect([...second.entries()]).toEqual([["b", "blob:b"], ["c", "blob:c"]]);
    expect(made).toEqual(["a", "b", "c"]);
    expect(revoked).toEqual(["blob:a"]);
  });
});
