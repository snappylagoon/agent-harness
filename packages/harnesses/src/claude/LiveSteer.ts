import { randomUUID } from "node:crypto";

import { AiSteerDeliveryUncertainty, SteerSentKind, coordinateSteers, type AiAgentContext, type AiCliPumpInput, type IAiHarnessServices, type SteerSent } from "@agent-harness/agent/Authoring";
import { claudeUserMessageFrame, ClaudeSessionMode } from "../bindings/ClaudeCode";

/**
 * Claude Code's steer port: a stream-json frame on the open stdin. The CLI reports `command_lifecycle` for the frame's
 * uuid, and `started` is the proof it took it. A frame written and never started is uncertain, never resent by itself.
 */
export function claudeLiveSteer(context: AiAgentContext, step: IAiHarnessServices, input: AiCliPumpInput) {
  const waiting = new Map<string, (sent: SteerSent) => void>();
  let ended = false;
  const steers = coordinateSteers(context, step, {
    ready: () => !ended && input.handle !== null,
    send: async ({ text, images }) => {
      const uuid = randomUUID();
      const sent = new Promise<SteerSent>((resolve) => waiting.set(uuid, resolve));
      try {
        await input.handle!.write(JSON.stringify(claudeUserMessageFrame(text, { mode: ClaudeSessionMode.Ephemeral }, uuid, images)));
      } catch {
        // The input was already closed: nothing reached the CLI.
        waiting.delete(uuid);
        return { kind: SteerSentKind.Unused };
      }
      return await sent;
    },
  });

  return {
    /** Feed every stdout line of the CLI. The first one shows the input is open. */
    read(line: string): void {
      steers.start();
      if (!line.includes('"command_lifecycle"')) return;
      let row: { type?: unknown; state?: unknown; command_uuid?: unknown };
      try {
        row = JSON.parse(line) as typeof row;
      } catch {
        return;
      }
      if (row.type !== "command_lifecycle" || row.state !== "started" || typeof row.command_uuid !== "string") return;
      waiting.get(row.command_uuid)?.({ kind: SteerSentKind.Accepted, receipt: row.command_uuid });
      waiting.delete(row.command_uuid);
    },
    /** The process ended or the run was aborted. */
    async close(): Promise<void> {
      ended = true;
      for (const resolve of waiting.values()) resolve({ kind: SteerSentKind.Uncertain, cause: AiSteerDeliveryUncertainty.TerminalExit });
      waiting.clear();
      await steers.close();
    },
  };
}
