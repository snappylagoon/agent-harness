import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor } from "@agent-harness/sessions/files/Extractor";

// Extractors that misbehave on purpose, each loadable in a Worker by its export name.

const extractor = { name: "fake", version: "0" };
const done = (text: string): IExtraction => ({ units: [{ index: 0, kind: "text", label: "text 1", text }], truncated: false, warnings: [], extractor });

function fake(type: string, export_: string, extract: IFileExtractor["extract"]): IFileExtractor {
  return { ...extractor, handles: (mediaType) => mediaType === type, worker: { module: import.meta.url, export: export_ }, extract };
}

/** Answers with the number of bytes it was given: proves bytes cross the worker boundary and plain JSON comes back. */
export const echoExtractor = fake("application/x-echo", "echoExtractor", async (input) => done(String(input.bytes.byteLength)));

/** Never returns, and never yields to the event loop: only a terminated worker ends it. */
export const hangingExtractor = fake("application/x-hang", "hangingExtractor", async () => {
  for (;;) {
    // spin
  }
});

/** Throws an error nobody typed. */
export const throwingExtractor = fake("application/x-throw", "throwingExtractor", async () => {
  throw new Error("boom");
});

/** Ends the worker thread without answering. */
export const exitingExtractor = fake("application/x-exit", "exitingExtractor", async () => {
  process.exit(3);
});

/** Refuses with a typed error that names its limit. */
export const refusingExtractor = fake("application/x-refuse", "refusingExtractor", async () => {
  throw new FileExtractionError(FileExtractionCode.LimitExceeded, "too many things", "maxUnzippedBytes");
});

/** Returns more units than the limit allows, to see the wrapper cut them. */
export const manyExtractor = fake("application/x-many", "manyExtractor", async () => ({
  units: Array.from({ length: 10 }, (_, index) => ({ index, kind: "text" as const, label: `text ${index}`, text: "abcd" })),
  truncated: false,
  warnings: [],
  extractor,
}));
