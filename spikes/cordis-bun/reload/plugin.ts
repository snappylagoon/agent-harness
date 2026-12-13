import type { Context } from "@deepseek-ai/cordis";
import { Shared, shared } from "@harness/kernel";
import { DEP } from "./lib/dep";
export const name = "reloadable";
export function apply(ctx: Context): void {
  const g = globalThis as any;
  g.__log ??= [];
  g.__log.push({ code: "plugin-v4", dep: DEP, sameSharedClass: shared instanceof Shared });
}
