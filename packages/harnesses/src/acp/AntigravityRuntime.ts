import { CliName, cliRuntime, type CliRuntime } from "../availability/CliRuntime";

export type AntigravityRuntime = CliRuntime;

/** Where `agy` is and its environment, read at run time (`availability/CliRuntime.ts`). */
export const antigravityRuntime = (): AntigravityRuntime => cliRuntime(CliName.Antigravity);
