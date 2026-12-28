import { Service, definePlugin } from "@agent-harness/plugin-sdk";
import type { Context, IScreenService } from "@agent-harness/plugin-sdk";

export type ScreenOptions = {
  readonly text: (text: string) => string;
};

export class ScreenService extends Service implements IScreenService {
  constructor(
    ctx: Context,
    readonly text: (text: string) => string,
  ) {
    super(ctx, "screen");
  }
}

export function liveScreen(ctx: Context): ((text: string) => string) | null {
  const current = (): ScreenService | undefined => ctx.get("screen") as ScreenService | undefined;
  return current() === undefined ? null : (text) => current()?.text(text) ?? "";
}

export default definePlugin<ScreenOptions>({
  name: "screen",
  capabilities: [],
  apply(ctx, options) {
    new ScreenService(ctx, options.text);
  },
});
