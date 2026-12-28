import { randomUUID } from "node:crypto";

import { AiSteerDeliveryUncertainty, nativeSteer, type AiAgentContext, type AiSteer, type IAiHarnessServices } from "@agent-harness/agent/Authoring";
import { claudeUserMessageFrame, ClaudeSessionMode } from "../bindings/ClaudeCode";
import type { AiCliPumpInput } from "@agent-harness/agent/Authoring";

/**
 * Writes steers into a running `claude` turn. The CLI reports `command_lifecycle` for each frame's uuid; a steer counts
 * as delivered only when the CLI says it `started` it. A CLI that never says so leaves the steer queued for the next turn.
 */
export function claudeLiveSteer(context: AiAgentContext, step: IAiHarnessServices, input: AiCliPumpInput) {
  const waiting = new Map<string, (started: boolean) => void>();
  let open = true;
  let chain: Promise<unknown> = Promise.resolve();

  const deliver = async (steer: AiSteer): Promise<void> => {
    const handle = input.handle;
    if (!open || handle === null || !steer.interrupt) return;
    const { text, images } = await nativeSteer(context, steer.message, step, true);
    if (!text && !images.length) return;
    const attempt = (await step.steerDelivery?.reserve(steer)) ?? null;
    if (step.steerDelivery && attempt === null) return;
    if (!open || (attempt !== null && !(await attempt.beginWrite()))) {
      await attempt?.release();
      return;
    }
    const uuid = randomUUID();
    const started = new Promise<boolean>((resolve) => waiting.set(uuid, resolve));
    try {
      await handle.write(JSON.stringify(claudeUserMessageFrame(text, { mode: ClaudeSessionMode.Ephemeral }, uuid, images)));
    } catch {
      // The input was already closed: nothing reached the CLI.
      waiting.delete(uuid);
      await attempt?.release();
      return;
    }
    if (!(await started)) {
      await attempt?.release();
      return;
    }
    if (attempt !== null && !(await attempt.accept(uuid))) {
      await attempt.uncertain(AiSteerDeliveryUncertainty.TerminalExit);
      return;
    }
    step.steering?.acknowledge(steer);
  };

  const unsubscribe = step.steering?.observe((steer) => {
    chain = chain.then(() => deliver(steer)).catch(() => undefined);
  });

  return {
    /** Feed every stdout line of the CLI. */
    read(line: string): void {
      if (!line.includes('"command_lifecycle"')) return;
      let row: { type?: unknown; state?: unknown; command_uuid?: unknown };
      try {
        row = JSON.parse(line) as typeof row;
      } catch {
        return;
      }
      if (row.type !== "command_lifecycle" || row.state !== "started" || typeof row.command_uuid !== "string") return;
      waiting.get(row.command_uuid)?.(true);
      waiting.delete(row.command_uuid);
    },
    /** The process ended: what never started was not used. */
    async close(): Promise<void> {
      open = false;
      unsubscribe?.();
      for (const resolve of waiting.values()) resolve(false);
      waiting.clear();
      await chain;
    },
  };
}
