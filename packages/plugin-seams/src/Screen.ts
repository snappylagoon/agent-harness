import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IScreenService } from "@agent-harness/kernel";

export type ScreenOptions = {
  /** Hides what must not be stored in a piece of free text (a person's PII). Given from code, never from a file. */
  readonly text: (text: string) => string;
};

/** The `screen` seam. */
export class ScreenService extends Service implements IScreenService {
  constructor(
    ctx: Context,
    readonly text: (text: string) => string,
  ) {
    super(ctx, "screen");
  }
}

/**
 * The screen as it is at each call, or null while none is mounted: free text in a cause's detail is then dropped, never
 * stored unscreened. A lost `screen` seam is the narrow case, not the open one.
 */
export function liveScreen(ctx: Context): ((text: string) => string) | null {
  const current = (): ScreenService | undefined => ctx.get("screen") as ScreenService | undefined;
  return current() === undefined ? null : (text) => current()?.text(text) ?? "";
}

/** Plugin `screen`: provides the `screen` seam from the function in its options (a host mounts it from code). */
export default definePlugin<ScreenOptions>({
  name: "screen",
  capabilities: [],
  apply(ctx, options) {
    new ScreenService(ctx, options.text);
  },
});
