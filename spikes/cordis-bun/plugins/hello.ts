import type { Context } from "@deepseek-ai/cordis";
export const name = "hello";
export function apply(ctx: Context, config: { greeting?: string }): void {
  (globalThis as any).__seen ??= [];
  (globalThis as any).__seen.push(`apply:${config.greeting ?? "none"}`);
  ctx.effect(() => () => void (globalThis as any).__seen.push(`dispose:${config.greeting ?? "none"}`));
}
