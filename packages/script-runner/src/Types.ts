export const ScriptLanguage = { typescript: "typescript", bash: "bash", python: "python" } as const;
export type ScriptLanguage = (typeof ScriptLanguage)[keyof typeof ScriptLanguage];

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 600_000;
export const DEFAULT_OUTPUT_CAP_BYTES = 1024 * 1024;

export type RunRequest = {
  readonly language: ScriptLanguage;
  readonly file: string;
  readonly cwd: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly env?: readonly string[];
  readonly dataDir: string;
  readonly signal?: AbortSignal;
  readonly maxOutputBytes?: number;
};

export type ScriptEnvelope = { readonly ok: boolean; readonly text: string; readonly files: readonly string[] };

type Common = { readonly durationMs: number; readonly stderrTail: string };

export type RunResult =
  | (Common & {
      readonly status: "finished";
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

export class ScriptRunnerError extends Error {
  constructor(
    readonly code: ScriptRunnerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScriptRunnerError";
  }
}
