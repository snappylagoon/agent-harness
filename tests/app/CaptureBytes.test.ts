import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { FileDownload } from "@agent-harness/client-sdk";
import { capturePng, type CaptureManifest } from "@agent-harness/app/features/automation/CaptureBytes";
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64"));
const capture: CaptureManifest = { id: "capture", sessionId: "session", pageId: "page", actionId: "action", artifactId: "png", sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length, width: 1, height: 1, mediaType: "image/png", createdAt: 1 };
function download(body: ReadableStream<Uint8Array>): FileDownload {
  return { status: 200, contentType: "application/octet-stream", contentLength: null, contentRange: null, body, bytes: async () => { throw Error("stream only"); }, blob: async () => { throw Error("stream only"); }, text: async () => { throw Error("stream only"); } };
}
test("PNG preview stops an overlong unknown-length transport before reading later chunks", async () => {
  let pulls = 0, cancelled = false;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(pulls === 1 ? png : new Uint8Array(1)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  await expect(capturePng(download(body), capture, new AbortController().signal)).rejects.toThrow("Capture exceeds its declared byte count.");
  expect({ pulls, cancelled }).toEqual({ pulls: 2, cancelled: true });
});
test("PNG preview cancellation interrupts a pending transport read and releases its stream lock", async () => {
  const abort = new AbortController(); let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const result = capturePng(download(body), capture, abort.signal); abort.abort();
  await expect(result).rejects.toThrow();
  expect(cancelled).toBe(true); expect(body.locked).toBe(false);
});
