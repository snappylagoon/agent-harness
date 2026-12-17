/** The languages a script may be written in. */
export const ScriptLanguage = { typescript: "typescript", bash: "bash", python: "python" } as const;
export type ScriptLanguage = (typeof ScriptLanguage)[keyof typeof ScriptLanguage];

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 600_000;
/** The most stdout kept in memory and returned (head and tail); more goes to a spill file in the data folder. */
export const DEFAULT_OUTPUT_CAP_BYTES = 1024 * 1024;

export type RunRequest = {
  readonly language: ScriptLanguage;
  /** The script file (absolute path). */
  readonly file: string;
  /** The working folder of the script. */
  readonly cwd: string;
  /** The JSON object written to the script's stdin. */
  readonly input: Readonly<Record<string, unknown>>;
  /** Default 30 s; clamped to 600 s. */
  readonly timeoutMs?: number;
  /** Names of the parent environment variables the script may see (secrets only by reference, never here by value). */
  readonly env?: readonly string[];
  /** The runner's own folder: stderr log, the empty bunfig, output spill files. */
  readonly dataDir: string;
  readonly signal?: AbortSignal;
  readonly maxOutputBytes?: number;
};

/** What a script prints on stdout, as one JSON object. */
export type ScriptEnvelope = { readonly ok: boolean; readonly text: string; readonly files: readonly string[] };

type Common = { readonly durationMs: number; readonly stderrTail: string };

/** The result of one run, by how it ended. */
export type RunResult =
  | (Common & {
      readonly status: "finished";
      /** The parsed envelope; null when stdout was not one (then `unstructured` is true and `text` is the raw capped stdout). */
      readonly envelope: ScriptEnvelope | null;
      readonly unstructured: boolean;
      readonly text: string;
      readonly cutBytes: number;
      readonly spillPath?: string;
    })
  | (Common & { readonly status: "failed"; readonly exitCode: number | null; readonly message: string })
  | (Common & { readonly status: "timed_out"; readonly timeoutMs: number })
  | (Common & { readonly status: "aborted" });

export const ScriptRunnerErrorCode = {
  runtime_missing: "runtime_missing",
  bad_request: "bad_request",
} as const;
export type ScriptRunnerErrorCode = (typeof ScriptRunnerErrorCode)[keyof typeof ScriptRunnerErrorCode];

/** A run that cannot start: the message says what to install or fix. */
export class ScriptRunnerError extends Error {
  constructor(
    readonly code: ScriptRunnerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScriptRunnerError";
  }
}
