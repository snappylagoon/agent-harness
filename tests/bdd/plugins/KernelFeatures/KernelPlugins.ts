import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IClockService, IToolEntry } from "@agent-harness/kernel";

/** The tiny plugins the kernel scenarios mount, as in-memory modules addressed `cordis:<name>`. */

export type Log = string[];

class LabelledClock extends Service implements IClockService {
  constructor(
    ctx: Context,
    readonly label: string,
  ) {
    super(ctx, "clock");
  }

  now(): Date {
    return new Date(0);
  }

  async sleep(): Promise<void> {}
}

function clockPlugin(log: Log, label: string) {
  return definePlugin({
    name: label,
    apply(ctx) {
      new LabelledClock(ctx, label);
      log.push(`${label} provided`);
    },
  });
}

function tool(): IToolEntry {
  return { handler: (input) => input };
}

export function plugins(log: Log): Record<string, unknown> {
  return {
    "clock-a": clockPlugin(log, "clock-a"),
    "clock-b": clockPlugin(log, "clock-b"),
    reporter: definePlugin({
      name: "reporter",
      inject: ["clock"],
      apply(ctx) {
        log.push(`reporter applied on ${(ctx.clock as unknown as LabelledClock).label}`);
        ctx.effect(() => () => void log.push("reporter disposed"));
      },
    }),
    "tools-a": definePlugin<{ prefix?: string }>({
      name: "tools-a",
      inject: ["tools"],
      apply(ctx, options) {
        const prefix = options.prefix ?? "";
        ctx.tools.register(`${prefix}echo`, tool(), ctx);
        ctx.tools.register(`${prefix}shout`, tool(), ctx);
      },
    }),
    "tools-dup": definePlugin({
      name: "tools-dup",
      inject: ["tools"],
      apply(ctx) {
        ctx.tools.register("echo", tool(), ctx);
      },
    }),
    "needs-storage": definePlugin({
      name: "needs-storage",
      inject: ["storage"],
      apply() {},
    }),
    bad: definePlugin({
      name: "bad",
      apply() {
        throw new Error("boom");
      },
    }),
  };
}
