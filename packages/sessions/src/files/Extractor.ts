/**
 * The file extractor port (docs/EXTRACTION.md, docs/specs/FILES_AND_INGESTION_PLAN.md Part B): turn the bytes of a document
 * into text units (pages, slides, sheets, sections) a search index can hold.
 *
 * - **An extractor is a pure function of bytes.** It reads no disk, opens no socket and keeps no state. Bytes in, plain JSON out.
 * - **Limits are part of the call.** `IFileLimits` bounds the input, the unzipped size, the units, the characters and the time.
 *   A cap on units or characters ends the output early (`truncated: true`, a warning names the limit); a limit that makes the
 *   file unsafe to read at all is refused with a `FileExtractionError` that names the limit.
 * - **`FileExtractors` runs an extractor under the safety wrapper.** An extractor that names a `worker` module runs in a Bun
 *   Worker that is terminated on overrun (`timeout`), so a hang or a crash ends only that file.
 */

import { WorkerId, workerUrl as findWorkerUrl } from "@agent-harness/core/Workers";

/** What a unit is: a PDF page, a presentation slide, a spreadsheet sheet, a document section, or a plain text part. */
export type FileUnitKind = "page" | "slide" | "sheet" | "section" | "text";

export interface IFileUnit {
  /** Position in the output, from 0. */
  readonly index: number;
  readonly kind: FileUnitKind;
  /** What a reader calls it: `page 12`, `slide 3: Title`, `sheet Budget`, `section Introduction`. */
  readonly label: string;
  readonly text: string;
}

export interface IExtraction {
  readonly units: readonly IFileUnit[];
  /** True when a cap on units or characters ended the output early. */
  readonly truncated: boolean;
  /** What was dropped or guessed: images not read, a hidden sheet, bytes replaced, a cap reached. */
  readonly warnings: readonly string[];
  /** Who produced it, recorded with the units so a file can be re-extracted when the extractor changes. */
  readonly extractor: { readonly name: string; readonly version: string };
}

export interface IFileInput {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly name?: string;
}

export interface IFileLimits {
  /** Refuse (`too_large`) an input longer than this. */
  readonly maxBytes: number;
  /** Stop after this many units (`truncated`). */
  readonly maxUnits: number;
  /** Stop after this many characters of text in all units (`truncated`). */
  readonly maxChars: number;
  /** Characters one unit may hold; a longer block is split into several units. */
  readonly maxUnitChars: number;
  /** Refuse (`limit_exceeded`) a zip whose entries declare more than this, or that inflates to more. */
  readonly maxUnzippedBytes: number;
  /** Refuse (`limit_exceeded`) a zip entry, or a zip, that inflates to more than this many times its compressed size. */
  readonly maxCompressionRatio: number;
  /** Abort (`timeout`) after this many milliseconds. */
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

/** The names a refusal gives to the limit it enforced (`FileExtractionError.limit`). */
export type FileLimitName = keyof IFileLimits;

/** The wire codes of a refusal. */
export const FileExtractionCode = {
  Unsupported: "unsupported",
  TooLarge: "too_large",
  Corrupt: "corrupt",
  Timeout: "timeout",
  LimitExceeded: "limit_exceeded",
} as const;
export type FileExtractionCode = (typeof FileExtractionCode)[keyof typeof FileExtractionCode];

/** Why a file gave no text. `limit` names the limit when the code is `too_large`, `timeout` or `limit_exceeded`. */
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

/** Where a Bun Worker finds the extractor: a module (a `file:` URL, the `import.meta.url` of its file) and the name it exports. */
export interface IExtractorWorkerSpec {
  readonly module: string;
  readonly export: string;
  /** The extractor's `name`, set by `FileExtractors` when it starts the Worker: how a worker finds a shipped extractor without importing `module` (`registerWorkerExtractors`). */
  readonly extractor?: string;
}

const workerExtractors = new Map<string, IFileExtractor>();

/**
 * Tell the Worker which extractors this build ships, by `name` (the worker entry of a compiled binary calls it before the worker starts
 * listening). A job whose extractor is listed here runs that object and `spec.module` is not imported: inside one executable every
 * bundled file's `import.meta.url` is the executable itself, so it cannot name a file. A job for an extractor not listed (a third
 * party's) still imports `spec.module`. Never called in the usual layout (sources on disk): the worker imports the module as before.
 */
export function registerWorkerExtractors(extractors: readonly IFileExtractor[]): void {
  for (const extractor of extractors) {
    workerExtractors.set(extractor.name, extractor);
  }
}

/** The extractor `registerWorkerExtractors` holds under this name, when its worker spec names the same export. */
export function workerExtractorFor(spec: IExtractorWorkerSpec): IFileExtractor | undefined {
  const found = spec.extractor === undefined ? undefined : workerExtractors.get(spec.extractor);
  return found?.worker?.export === spec.export ? found : undefined;
}

export interface IFileExtractor {
  readonly name: string;
  readonly version: string;
  /** Whether this extractor takes the media type (parameters such as `; charset=utf-8` already removed, lower case). */
  handles(mediaType: string): boolean;
  /** Set it and `FileExtractors` runs the extractor in a Worker it can terminate; left out, it runs in this thread. */
  readonly worker?: IExtractorWorkerSpec;
  extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction>;
}

/** The media type without parameters, in lower case. */
export function bareMediaType(mediaType: string): string {
  return (mediaType.split(";", 1)[0] ?? "").trim().toLowerCase();
}

export interface IFileExtractorsOptions {
  /** Defaults for the limits a call does not give. */
  readonly limits?: Partial<IFileLimits>;
  /**
   * Where the extraction Worker's entry is (a `file:` URL or a path). Default: `ExtractWorker.ts` beside this file. A compiled
   * binary names where its worker entry landed (docs/COMPILED_BUILD.md).
   */
  readonly workerUrl?: string | URL;
}

/** The extractors of a host, chosen by media type, and the safety wrapper every extraction runs under. */
export class FileExtractors {
  private readonly rows: IFileExtractor[] = [];
  private readonly limits: IFileLimits;
  private readonly workerUrl: string | URL | undefined;

  constructor(options: IFileExtractorsOptions = {}) {
    this.limits = { ...DEFAULT_FILE_LIMITS, ...options.limits };
    this.workerUrl = options.workerUrl;
  }

  /** Add an extractor. One added later wins over an earlier one for the same media type. */
  register(extractor: IFileExtractor): this {
    this.rows.unshift(extractor);
    return this;
  }

  /** The extractor for a media type, or undefined. */
  find(mediaType: string): IFileExtractor | undefined {
    const bare = bareMediaType(mediaType);
    return this.rows.find((row) => row.handles(bare));
  }

  /**
   * Choose the extractor, check the size, run it under the time limit and clamp the result to the limits. Throws a
   * `FileExtractionError` (`unsupported` when no extractor takes the type).
   */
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

/** What the worker sends back: plain JSON either way. */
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

/** A typed error stays; anything else an extractor throws is a file it could not read. */
export function asExtractionError(error: unknown): FileExtractionError {
  if (error instanceof FileExtractionError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new FileExtractionError(FileExtractionCode.Corrupt, message);
}

/** The cap on units and characters again, on whatever an extractor returned, so a custom extractor cannot exceed them. */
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
