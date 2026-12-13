// The kernel and the plugins are imported by path (the name guard scans tests/); the plugins import the kernel by package name,
// which resolves to the same files, so the classes are one.
import { definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import manualClock from "@agent-harness/plugin-clock/Manual";
import systemClock from "@agent-harness/plugin-clock/System";
import skillsDirectory from "@agent-harness/plugin-skills/Directory";
import storage, { storageOf } from "@agent-harness/plugin-storage/Storage";
import builtinTools from "@agent-harness/plugin-tools/Builtin";
import runtimeTools, { tool } from "@agent-harness/plugin-tools/Local";

import { z } from "zod";

import { AiToolAccess } from "@agent-harness/agent/tools/Contract";

export type Log = string[];

const identities = new WeakMap<object, number>();

let issued = 0;

function identityOf(value: object): number {
  if (!identities.has(value)) {
    issued += 1;
    identities.set(value, issued);
  }
  return identities.get(value)!;
}

const shout = tool({
  name: "shout",
  description: "Upper-cases its text.",
  input: z.object({ text: z.string() }),
  access: AiToolAccess.Read,
  run: ({ text }) => text.toUpperCase(),
});

/** The plugins the scenarios mount, as in-memory modules addressed `cordis:<name>`: the real ones and tiny dependents. */
export function plugins(log: Log): Record<string, unknown> {
  return {
    "tools-builtin": builtinTools,
    "tools-shout": definePlugin({
      name: "tools-shout",
      inject: ["tools"],
      apply: (ctx: Context) => runtimeTools.apply(ctx, { declarations: [shout] }),
    }),
    "skills-directory": skillsDirectory,
    storage,
    "clock-system": systemClock,
    "clock-manual": manualClock,
    "clock-reader": definePlugin({
      name: "clock-reader",
      inject: ["clock"],
      apply(ctx) {
        log.push(`clock reads ${ctx.clock.now().toISOString()}`);
      },
    }),
    "storage-reader": definePlugin({
      name: "storage-reader",
      inject: ["storage"],
      apply(ctx) {
        const service = storageOf(ctx);
        log.push(`storage reads ${service.kind} instance ${identityOf(service.storage)}`);
      },
    }),
    bad: definePlugin({
      name: "bad",
      apply() {
        throw new Error("boom");
      },
    }),
  };
}
