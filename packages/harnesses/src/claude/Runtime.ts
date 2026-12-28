import { CliName, cliRuntime, type CliRuntime, type CliRuntimeOptions } from "../availability/CliRuntime";

export type ClaudeCliRuntime = CliRuntime;

/** Where `claude` is on this machine, and the environment to run it with (read at run time: `availability/CliRuntime.ts`). */
export function claudeCliRuntime(source?: CliRuntimeOptions["source"], platform?: NodeJS.Platform): ClaudeCliRuntime {
  return cliRuntime(CliName.ClaudeCode, { ...(source === undefined ? {} : { source }), ...(platform === undefined ? {} : { platform }) });
}
