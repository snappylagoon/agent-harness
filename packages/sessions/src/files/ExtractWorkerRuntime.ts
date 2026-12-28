import { asExtractionError, workerExtractorFor } from "./Extractor";
import type { IExtraction, IExtractorWorkerSpec, IFileExtractor, IFileInput, IFileLimits } from "./Extractor";

declare const self: Worker;

type Job = { readonly spec: IExtractorWorkerSpec; readonly input: IFileInput; readonly limits: IFileLimits };

/** Install the extractor worker protocol only in a worker entry that opts in. */
export function startExtractWorker(): void {
  self.onmessage = async (event: MessageEvent<Job>) => {
    const { spec, input, limits } = event.data;
    try {
      const extractor = workerExtractorFor(spec) ?? (await loadExtractor(spec));
      const extraction: IExtraction = await extractor.extract(input, limits);
      self.postMessage({ ok: true, extraction });
    } catch (error) {
      const typed = asExtractionError(error);
      self.postMessage({ ok: false, error: { code: typed.code, message: typed.message, limit: typed.limit } });
    }
  };
}

async function loadExtractor(spec: IExtractorWorkerSpec): Promise<IFileExtractor> {
  const loaded = (await import(spec.module)) as Record<string, IFileExtractor | undefined>;
  const extractor = loaded[spec.export];
  if (extractor === undefined) {
    throw new Error(`module ${spec.module} exports no '${spec.export}'`);
  }
  return extractor;
}
