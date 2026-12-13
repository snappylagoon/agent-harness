// The Worker an extraction runs in (`FileExtractors`): loads the extractor module it is told, runs it, answers with plain JSON.
// It is never imported; `new Worker(...)` starts it. Bytes come in by structured clone, nothing is written to disk.
// No top-level `await` here or in any worker entry: a job posted before `onmessage` is set is lost.
import { asExtractionError, workerExtractorFor } from "./Extractor";
import type { IExtraction, IExtractorWorkerSpec, IFileExtractor, IFileInput, IFileLimits } from "./Extractor";

declare const self: Worker;

type Job = { readonly spec: IExtractorWorkerSpec; readonly input: IFileInput; readonly limits: IFileLimits };

self.onmessage = async (event: MessageEvent<Job>) => {
  const { spec, input, limits } = event.data;
  try {
    // a shipped extractor (registered by a compiled build's worker entry) is found by name; anything else is imported
    const extractor = workerExtractorFor(spec) ?? (await loadExtractor(spec));
    const extraction: IExtraction = await extractor.extract(input, limits);
    self.postMessage({ ok: true, extraction });
  } catch (error) {
    const typed = asExtractionError(error);
    self.postMessage({ ok: false, error: { code: typed.code, message: typed.message, limit: typed.limit } });
  }
};

async function loadExtractor(spec: IExtractorWorkerSpec): Promise<IFileExtractor> {
  const loaded = (await import(spec.module)) as Record<string, IFileExtractor | undefined>;
  const extractor = loaded[spec.export];
  if (extractor === undefined) {
    throw new Error(`module ${spec.module} exports no '${spec.export}'`);
  }
  return extractor;
}
