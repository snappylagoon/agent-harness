import { CliName, cliRuntime, type CliRuntime } from "../availability/CliRuntime";

export type CodexRuntime = CliRuntime;

/** Where `codex` is and its environment, read at run time (`availability/CliRuntime.ts`). */
export const codexRuntime = (): CodexRuntime => cliRuntime(CliName.Codex);
