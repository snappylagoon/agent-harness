import type { AgentClient, FileDownload } from "@agent-harness/client-sdk";
import { BROWSER_CONTROLLER_LIMITS } from "@agent-harness/protocol/BrowserAutomation";
export type CaptureManifest = Awaited<ReturnType<AgentClient["browser"]["captures"]["get"]>>;
/** Local preview is restricted to bounded hash-verified PNG; no HTML/SVG/trace decoder or executable link. */
export async function capturePng(download: FileDownload, capture: CaptureManifest, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (capture.mediaType !== "image/png" || capture.bytes < 33 || capture.bytes > BROWSER_CONTROLLER_LIMITS.captureBytes || capture.width * capture.height > BROWSER_CONTROLLER_LIMITS.capturePixels || download.status !== 200 || download.contentLength !== null && download.contentLength !== capture.bytes) { await download.body.cancel().catch(() => undefined); throw new Error("Capture metadata is invalid or exceeds preview limits."); }
  const reader = download.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    while (true) { const result = await reader.read(); signal.throwIfAborted(); if (result.done) break; length += result.value.byteLength; if (length > capture.bytes) throw new Error("Capture exceeds its declared byte count."); chunks.push(result.value.slice()); }
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const data = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  const signature = Array.from(data.subarray(0, 8), byte => byte.toString(16).padStart(2, "0")).join("");
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), byte => byte.toString(16).padStart(2, "0")).join("");
  const view = new DataView(data.buffer);
  if (length !== capture.bytes || signature !== "89504e470d0a1a0a" || view.getUint32(8) !== 13 || String.fromCharCode(...data.subarray(12, 16)) !== "IHDR" || view.getUint32(16) !== capture.width || view.getUint32(20) !== capture.height || digest !== capture.sha256) throw new Error("Capture PNG bytes do not match the stored manifest.");
  signal.throwIfAborted(); return data;
}
