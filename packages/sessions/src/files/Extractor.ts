
import { WorkerId, workerUrl as findWorkerUrl } from "@agent-harness/core/Workers";

export type FileUnitKind = "page" | "slide" | "sheet" | "section" | "text";

export interface IFileUnit {
  readonly index: number;
  readonly kind: FileUnitKind;
  readonly label: string;
  readonly text: string;
}

export interface IExtraction {
  readonly units: readonly IFileUnit[];
  readonly truncated: boolean;
  readonly warnings: readonly string[];
  readonly extractor: { readonly name: string; readonly version: string };
}

export interface IFileInput {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly name?: string;
}

export interface IFileLimits {
  readonly maxBytes: number;
  readonly maxUnits: number;
  readonly maxChars: number;
  readonly maxUnitChars: number;
  readonly maxUnzippedBytes: number;
  readonly maxCompressionRatio: number;
  readonly timeoutMs: number;
}

export const DEFAULT_FILE_LIMITS: IFileLimits = Object.freeze({
  maxBytes: 32 * 1024 * 1024,
  maxUnits: 2000,
  maxChars: 2_000_000,
  maxUnitChars: 8000,
  maxUnzippedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 100,
  timeoutMs: 30_000,
});

export type FileLimitName = keyof IFileLimits;

export const FileExtractionCode = {
  Unsupported: "unsupported",
  TooLarge: "too_large",
  Corrupt: "corrupt",
  Timeout: "timeout",
  LimitExceeded: "limit_exceeded",
} as const;
export type FileExtractionCode = (typeof FileExtractionCode)[keyof typeof FileExtractionCode];

export class FileExtractionError extends Error {
  constructor(
    readonly code: FileExtractionCode,
    message: string,
    readonly limit?: FileLimitName,
  ) {
    super(message);
    this.name = "FileExtractionError";
  }
}

export interface IExtractorWorkerSpec {
  readonly module: string;
  readonly export: string;
  readonly extractor?: string;
}

const workerExtractors = new Map<string, IFileExtractor>();

export function registerWorkerExtractors(extractors: readonly IFileExtractor[]): void {
  for (const extractor of extractors) {
    workerExtractors.set(extractor.name, extractor);
  }
}

export function workerExtractorFor(spec: IExtractorWorkerSpec): IFileExtractor | undefined {
  const found = spec.extractor === undefined ? undefined : workerExtractors.get(spec.extractor);
  return found?.worker?.export === spec.export ? found : undefined;
}

export interface IFileExtractor {
  readonly name: string;
  readonly version: string;
  handles(mediaType: string): boolean;
  readonly worker?: IExtractorWorkerSpec;
  extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction>;
}

export function bareMediaType(mediaType: string): string {
  return (mediaType.split(";", 1)[0] ?? "").trim().toLowerCase();
}

export interface IFileExtractorsOptions {
  readonly limits?: Partial<IFileLimits>;
  readonly workerUrl?: string | URL;
}

export class FileExtractors {
  private readonly rows: IFileExtractor[] = [];
  private readonly limits: IFileLimits;
  private readonly workerUrl: string | URL | undefined;

  constructor(options: IFileExtractorsOptions = {}) {
    this.limits = { ...DEFAULT_FILE_LIMITS, ...options.limits };
    this.workerUrl = options.workerUrl;
  }

  register(extractor: IFileExtractor): this {
    this.rows.unshift(extractor);
    return this;
  }

  find(mediaType: string): IFileExtractor | undefined {
    const bare = bareMediaType(mediaType);
    return this.rows.find((row) => row.handles(bare));
  }

  async extract(input: IFileInput, limits: Partial<IFileLimits> = {}): Promise<IExtraction> {
    const effective: IFileLimits = { ...this.limits, ...limits };
    const extractor = this.find(input.mediaType);
    if (extractor === undefined) {
      throw new FileExtractionError(FileExtractionCode.Unsupported, `no extractor takes media type '${input.mediaType}'`);
    }
    if (input.bytes.byteLength > effective.maxBytes) {
      throw new FileExtractionError(
        FileExtractionCode.TooLarge,
        `file is ${input.bytes.byteLength} bytes, over maxBytes ${effective.maxBytes}`,
        "maxBytes",
      );
    }
    const clean = { ...input, mediaType: bareMediaType(input.mediaType) };
    const raw =
      extractor.worker === undefined
        ? await runInThread(extractor, clean, effective)
        : await runInWorker({ ...extractor.worker, extractor: extractor.name }, clean, effective, this.workerUrl);
    return clamp(raw, effective);
  }
}

async function runInThread(extractor: IFileExtractor, input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const overrun = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(limits)), limits.timeoutMs);
  });
  try {
    return await Promise.race([extractor.extract(input, limits), overrun]);
  } catch (error) {
    throw asExtractionError(error);
  } finally {
    clearTimeout(timer);
  }
}

type WorkerReply =
  | { readonly ok: true; readonly extraction: IExtraction }
  | {
      readonly ok: false;
      readonly error: { readonly code: FileExtractionCode; readonly message: string; readonly limit?: FileLimitName };
    };

function runInWorker(spec: IExtractorWorkerSpec, input: IFileInput, limits: IFileLimits, workerUrl?: string | URL): Promise<IExtraction> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl === undefined ? findWorkerUrl(WorkerId.Extractor, import.meta.url) : String(workerUrl));
    let done = false;
    const finish = (settle: () => void): void => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        void worker.terminate();
        settle();
      }
    };
    const timer = setTimeout(() => finish(() => reject(timeoutError(limits))), limits.timeoutMs);
    worker.onmessage = (event: MessageEvent<WorkerReply>) =>
      finish(() => {
        const reply = event.data;
        if (reply.ok) {
          resolve(reply.extraction);
        } else {
          reject(new FileExtractionError(reply.error.code, reply.error.message, reply.error.limit));
        }
      });
    worker.onerror = (event: ErrorEvent) =>
      finish(() => reject(new FileExtractionError(FileExtractionCode.Corrupt, `extractor crashed: ${event.message}`)));
    worker.addEventListener("close", () =>
      finish(() => reject(new FileExtractionError(FileExtractionCode.Corrupt, "extractor ended without an answer"))),
    );
    worker.postMessage({ spec, input, limits });
  });
}

function timeoutError(limits: IFileLimits): FileExtractionError {
  return new FileExtractionError(FileExtractionCode.Timeout, `extraction passed timeoutMs ${limits.timeoutMs}`, "timeoutMs");
}

export function asExtractionError(error: unknown): FileExtractionError {
  if (error instanceof FileExtractionError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new FileExtractionError(FileExtractionCode.Corrupt, message);
}

function clamp(extraction: IExtraction, limits: IFileLimits): IExtraction {
  const warnings = [...extraction.warnings];
  let truncated = extraction.truncated;
  const units: IFileUnit[] = [];
  let chars = 0;
  for (const unit of extraction.units) {
    if (units.length >= limits.maxUnits) {
      truncated = true;
      warnings.push(`maxUnits ${limits.maxUnits} reached: later units dropped`);
      break;
    }
    const room = limits.maxChars - chars;
    if (unit.text.length > room) {
      truncated = true;
      warnings.push(`maxChars ${limits.maxChars} reached: text cut`);
      if (room > 0) {
        units.push({ ...unit, index: units.length, text: unit.text.slice(0, room) });
      }
      break;
    }
    chars += unit.text.length;
    units.push({ ...unit, index: units.length });
  }
  return { units, truncated, warnings, extractor: extraction.extractor };
}
