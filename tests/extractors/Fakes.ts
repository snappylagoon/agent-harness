import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor } from "@agent-harness/sessions/files/Extractor";


const extractor = { name: "fake", version: "0" };
const done = (text: string): IExtraction => ({ units: [{ index: 0, kind: "text", label: "text 1", text }], truncated: false, warnings: [], extractor });

function fake(type: string, export_: string, extract: IFileExtractor["extract"]): IFileExtractor {
  return { ...extractor, handles: (mediaType) => mediaType === type, worker: { module: import.meta.url, export: export_ }, extract };
}

export const echoExtractor = fake("application/x-echo", "echoExtractor", async (input) => done(String(input.bytes.byteLength)));

export const hangingExtractor = fake("application/x-hang", "hangingExtractor", async () => {
  for (;;) {
  }
});

export const throwingExtractor = fake("application/x-throw", "throwingExtractor", async () => {
  throw new Error("boom");
});

export const exitingExtractor = fake("application/x-exit", "exitingExtractor", async () => {
  process.exit(3);
});

export const refusingExtractor = fake("application/x-refuse", "refusingExtractor", async () => {
  throw new FileExtractionError(FileExtractionCode.LimitExceeded, "too many things", "maxUnzippedBytes");
});

export const manyExtractor = fake("application/x-many", "manyExtractor", async () => ({
  units: Array.from({ length: 10 }, (_, index) => ({ index, kind: "text" as const, label: `text ${index}`, text: "abcd" })),
  truncated: false,
  warnings: [],
  extractor,
}));
